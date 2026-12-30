#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <fcntl.h>
#include <linux/videodev2.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#include <libswscale/swscale.h>

#define MAX_OUT_DEVS 4

static volatile sig_atomic_t g_running = 1;
static volatile sig_atomic_t g_release_input = 0;
static volatile sig_atomic_t g_hold_input = 0;

static void handle_stop(int sig) {
    (void)sig;
    g_running = 0;
}

static void handle_release(int sig) {
    (void)sig;
    g_release_input = 1;
    g_hold_input = 1;
}

static void handle_resume(int sig) {
    (void)sig;
    g_hold_input = 0;
}

static int xioctl(int fd, unsigned long request, void *arg) {
    int r;
    do {
        r = ioctl(fd, request, arg);
    } while (r == -1 && errno == EINTR);
    return r;
}

static void sleep_ms(int ms) {
    struct timespec ts = { ms / 1000, (ms % 1000) * 1000000L };
    nanosleep(&ts, NULL);
}

static uint64_t monotonic_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)ts.tv_nsec / 1000000ULL;
}

static int create_preview_server(const char *sock_path) {
    if (!sock_path || !sock_path[0]) return -1;
    unlink(sock_path);
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK, 0);
    if (fd < 0) return -1;

    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    if (strlen(sock_path) >= sizeof(addr.sun_path)) {
        close(fd);
        return -1;
    }
    snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", sock_path);

    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        close(fd);
        return -1;
    }
    if (listen(fd, 2) < 0) {
        close(fd);
        unlink(sock_path);
        return -1;
    }
    return fd;
}

static int send_preview_frame(int client_fd, uint32_t w, uint32_t h, const uint8_t *rgba, size_t rgba_size) {
    uint8_t header[8];
    header[0] = (uint8_t)(w & 0xff);
    header[1] = (uint8_t)((w >> 8) & 0xff);
    header[2] = (uint8_t)((w >> 16) & 0xff);
    header[3] = (uint8_t)((w >> 24) & 0xff);
    header[4] = (uint8_t)(h & 0xff);
    header[5] = (uint8_t)((h >> 8) & 0xff);
    header[6] = (uint8_t)((h >> 16) & 0xff);
    header[7] = (uint8_t)((h >> 24) & 0xff);

    const uint8_t *parts[2] = { header, rgba };
    size_t lens[2] = { sizeof(header), rgba_size };
    for (int p = 0; p < 2; p++) {
        size_t sent = 0;
        while (sent < lens[p]) {
            ssize_t n = send(client_fd, parts[p] + sent, lens[p] - sent, MSG_NOSIGNAL | MSG_DONTWAIT);
            if (n > 0) {
                sent += (size_t)n;
                continue;
            }
            if (n < 0 && errno == EINTR) continue;
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                if (p == 0 && sent == 0) {
                    return 0; // Drop frame cleanly without desyncing stream.
                }
                struct pollfd pfd = { .fd = client_fd, .events = POLLOUT };
                if (poll(&pfd, 1, 12) <= 0) {
                    return -1; // Slow/stalled client; close to preserve framing.
                }
                continue;
            }
            return -1;
        }
    }
    return 1;
}

static int even_clamp(int v, int min_v, int max_v) {
    if (v < min_v) v = min_v;
    if (v > max_v) v = max_v;
    v &= ~1;
    if (v < min_v) v = min_v;
    return v;
}

static uint8_t clamp_u8(double v) {
    if (v <= 0.0) return 0;
    if (v >= 255.0) return 255;
    return (uint8_t)(v + 0.5);
}

typedef struct {
    double zoom;
    double pan_x;
    double pan_y;
    int mirror;
    int rotation;
    double brightness;
    double contrast;
    double saturation;
    double tone_boost;
    double temperature;
    double tint;
    double gamma;
    double sharpness;
    int lut_id;
    double lut_strength;
    int privacy;
    double bokeh;
    double spotlight;
    double face_x;
    double face_y;
    int overlay_mode;
    char overlay_text[64];
    int aspect_mode;
    int expected_in_w;
    int expected_in_h;
    int y_lut_active;
    int u_lut_active;
    int v_lut_active;
    uint8_t y_lut[256];
    uint8_t u_lut[256];
    uint8_t v_lut[256];
    long mtime_sec;
    long mtime_nsec;
    int has_mtime;
} FxConfig;

static int parse_lut_id(const char *val) {
    if (strcmp(val, "teal_orange") == 0) return 1;
    if (strcmp(val, "filmic") == 0) return 2;
    if (strcmp(val, "cool_crisp") == 0) return 3;
    if (strcmp(val, "bw_noir") == 0) return 4;
    if (strcmp(val, "golden") == 0) return 5;
    return 0;
}

static int parse_overlay_mode(const char *val) {
    if (strcmp(val, "lower_third") == 0) return 1;
    if (strcmp(val, "frame") == 0) return 2;
    return 0;
}

static int parse_aspect_mode(const char *val) {
    if (strcmp(val, "4:3") == 0) return 1;
    if (strcmp(val, "1:1") == 0) return 2;
    if (strcmp(val, "9:16") == 0) return 3;
    return 0;
}

static void rebuild_luts(FxConfig *cfg) {
    cfg->y_lut_active = (cfg->brightness != 0.0 || cfg->contrast != 1.0 || cfg->tone_boost > 0.001 || fabs(cfg->gamma - 1.0) > 0.005);
    double effective_sat = (cfg->lut_id == 4 && cfg->lut_strength > 0.01)
        ? cfg->saturation * (1.0 - cfg->lut_strength)
        : cfg->saturation;
    double u_shift = -cfg->temperature * 0.65 - cfg->tint * 0.30;
    double v_shift = cfg->temperature * 0.28 - cfg->tint * 0.65;
    cfg->u_lut_active = (fabs(effective_sat - 1.0) > 0.005 || fabs(u_shift) > 0.05);
    cfg->v_lut_active = (fabs(effective_sat - 1.0) > 0.005 || fabs(v_shift) > 0.05);

    double inv_gamma = (cfg->gamma > 0.1) ? (1.0 / cfg->gamma) : 1.0;

    for (int i = 0; i < 256; i++) {
        double yn = i / 255.0;
        if (fabs(inv_gamma - 1.0) > 0.005) {
            yn = pow(yn, inv_gamma);
        }
        if (cfg->tone_boost > 0.001) {
            double inv = 1.0 - yn;
            yn = yn + (cfg->tone_boost * 0.45) * yn * inv * inv;
            if (yn > 1.0) yn = 1.0;
        }
        double yv = (yn * 255.0 - 128.0) * cfg->contrast + 128.0 + cfg->brightness;
        cfg->y_lut[i] = clamp_u8(yv);

        double uval = (i - 128.0) * effective_sat + 128.0 + u_shift;
        double vval = (i - 128.0) * effective_sat + 128.0 + v_shift;
        cfg->u_lut[i] = clamp_u8(uval);
        cfg->v_lut[i] = clamp_u8(vval);
    }
}

static void load_fx_config(const char *path, FxConfig *cfg) {
    struct stat st;
    if (stat(path, &st) != 0) return;
    if (cfg->has_mtime &&
        st.st_mtim.tv_sec == cfg->mtime_sec &&
        st.st_mtim.tv_nsec == cfg->mtime_nsec) {
        return;
    }

    FILE *fp = fopen(path, "r");
    if (!fp) return;

    double zoom = cfg->zoom;
    double pan_x = cfg->pan_x;
    double pan_y = cfg->pan_y;
    int mirror = cfg->mirror;
    int rotation = cfg->rotation;
    double brightness = cfg->brightness;
    double contrast = cfg->contrast;
    double saturation = cfg->saturation;
    double tone_boost = cfg->tone_boost;
    double temperature = cfg->temperature;
    double tint = cfg->tint;
    double gamma = cfg->gamma;
    double sharpness = cfg->sharpness;
    int lut_id = cfg->lut_id;
    double lut_strength = cfg->lut_strength;
    int privacy = cfg->privacy;
    double bokeh = cfg->bokeh;
    double spotlight = cfg->spotlight;
    double face_x = cfg->face_x;
    double face_y = cfg->face_y;
    int overlay_mode = cfg->overlay_mode;
    int aspect_mode = cfg->aspect_mode;
    int expected_in_w = cfg->expected_in_w;
    int expected_in_h = cfg->expected_in_h;
    char overlay_text[64];
    snprintf(overlay_text, sizeof(overlay_text), "%s", cfg->overlay_text);

    char line[256];
    while (fgets(line, sizeof(line), fp)) {
        char *eq = strchr(line, '=');
        if (!eq) continue;
        *eq = '\0';
        char *key = line;
        char *val = eq + 1;
        size_t len = strlen(val);
        while (len > 0 && (val[len - 1] == '\n' || val[len - 1] == '\r' || val[len - 1] == ' ')) {
            val[--len] = '\0';
        }
        if (strcmp(key, "zoom") == 0) {
            double z = strtod(val, NULL);
            if (z >= 1.0 && z <= 4.0) zoom = z;
        } else if (strcmp(key, "pan_x") == 0) {
            double px = strtod(val, NULL);
            if (px >= -1.0 && px <= 1.0) pan_x = px;
        } else if (strcmp(key, "pan_y") == 0) {
            double py = strtod(val, NULL);
            if (py >= -1.0 && py <= 1.0) pan_y = py;
        } else if (strcmp(key, "mirror") == 0) {
            mirror = (strcmp(val, "1") == 0 || strcmp(val, "on") == 0 || strcmp(val, "true") == 0) ? 1 : 0;
        } else if (strcmp(key, "rotation") == 0) {
            int r = atoi(val);
            if (r == 0 || r == 90 || r == 180 || r == 270) rotation = r;
        } else if (strcmp(key, "brightness") == 0) {
            double b = strtod(val, NULL);
            if (b >= -80.0 && b <= 80.0) brightness = b;
        } else if (strcmp(key, "contrast") == 0) {
            double c = strtod(val, NULL);
            if (c >= 0.5 && c <= 2.0) contrast = c;
        } else if (strcmp(key, "saturation") == 0) {
            double s = strtod(val, NULL);
            if (s >= 0.0 && s <= 2.0) saturation = s;
        } else if (strcmp(key, "tone_boost") == 0) {
            double t = strtod(val, NULL);
            if (t >= 0.0 && t <= 1.0) tone_boost = t;
        } else if (strcmp(key, "temperature") == 0) {
            double tp = strtod(val, NULL);
            if (tp >= -50.0 && tp <= 50.0) temperature = tp;
        } else if (strcmp(key, "tint") == 0) {
            double tn = strtod(val, NULL);
            if (tn >= -50.0 && tn <= 50.0) tint = tn;
        } else if (strcmp(key, "gamma") == 0) {
            double gm = strtod(val, NULL);
            if (gm >= 0.5 && gm <= 2.0) gamma = gm;
        } else if (strcmp(key, "sharpness") == 0) {
            double sh = strtod(val, NULL);
            if (sh >= 0.0 && sh <= 2.0) sharpness = sh;
        } else if (strcmp(key, "lut") == 0) {
            lut_id = parse_lut_id(val);
        } else if (strcmp(key, "lut_strength") == 0) {
            double ls = strtod(val, NULL);
            if (ls >= 0.0 && ls <= 1.0) lut_strength = ls;
        } else if (strcmp(key, "privacy") == 0) {
            privacy = (strcmp(val, "1") == 0 || strcmp(val, "on") == 0 || strcmp(val, "true") == 0) ? 1 : 0;
        } else if (strcmp(key, "bokeh") == 0) {
            double bk = strtod(val, NULL);
            if (bk >= 0.0 && bk <= 1.0) bokeh = bk;
        } else if (strcmp(key, "spotlight") == 0) {
            double sp = strtod(val, NULL);
            if (sp >= 0.0 && sp <= 1.0) spotlight = sp;
        } else if (strcmp(key, "face_x") == 0) {
            double fx = strtod(val, NULL);
            if (fx >= -1.0 && fx <= 1.0) face_x = fx;
        } else if (strcmp(key, "face_y") == 0) {
            double fy = strtod(val, NULL);
            if (fy >= -1.0 && fy <= 1.0) face_y = fy;
        } else if (strcmp(key, "overlay_mode") == 0) {
            overlay_mode = parse_overlay_mode(val);
        } else if (strcmp(key, "overlay_text") == 0) {
            snprintf(overlay_text, sizeof(overlay_text), "%s", val);
        } else if (strcmp(key, "aspect_ratio") == 0) {
            aspect_mode = parse_aspect_mode(val);
        } else if (strcmp(key, "in_width") == 0) {
            int w = atoi(val);
            if (w >= 16 && w <= 4096) expected_in_w = even_clamp(w, 16, 4096);
        } else if (strcmp(key, "in_height") == 0) {
            int h = atoi(val);
            if (h >= 16 && h <= 4096) expected_in_h = even_clamp(h, 16, 4096);
        }
    }
    fclose(fp);

    cfg->zoom = zoom;
    cfg->pan_x = pan_x;
    cfg->pan_y = pan_y;
    cfg->mirror = mirror;
    cfg->rotation = rotation;
    cfg->brightness = brightness;
    cfg->contrast = contrast;
    cfg->saturation = saturation;
    cfg->tone_boost = tone_boost;
    cfg->temperature = temperature;
    cfg->tint = tint;
    cfg->gamma = gamma;
    cfg->sharpness = sharpness;
    cfg->lut_id = lut_id;
    cfg->lut_strength = lut_strength;
    cfg->privacy = privacy;
    cfg->bokeh = bokeh;
    cfg->spotlight = spotlight;
    cfg->face_x = face_x;
    cfg->face_y = face_y;
    cfg->overlay_mode = overlay_mode;
    cfg->aspect_mode = aspect_mode;
    cfg->expected_in_w = expected_in_w;
    cfg->expected_in_h = expected_in_h;
    snprintf(cfg->overlay_text, sizeof(cfg->overlay_text), "%s", overlay_text);
    cfg->mtime_sec = st.st_mtim.tv_sec;
    cfg->mtime_nsec = st.st_mtim.tv_nsec;
    cfg->has_mtime = 1;
    rebuild_luts(cfg);
}

static void apply_luts_yu12(uint8_t *buf, int w, int h, const FxConfig *cfg) {
    size_t y_size = (size_t)w * (size_t)h;
    size_t uv_size = y_size / 4;
    if (cfg->y_lut_active) {
        const uint8_t *lut = cfg->y_lut;
        for (size_t i = 0; i < y_size; i++) {
            buf[i] = lut[buf[i]];
        }
    }
    if (cfg->u_lut_active) {
        const uint8_t *ulut = cfg->u_lut;
        uint8_t *u = buf + y_size;
        for (size_t i = 0; i < uv_size; i++) {
            u[i] = ulut[u[i]];
        }
    }
    if (cfg->v_lut_active) {
        const uint8_t *vlut = cfg->v_lut;
        uint8_t *v = buf + y_size + uv_size;
        for (size_t i = 0; i < uv_size; i++) {
            v[i] = vlut[v[i]];
        }
    }

    if (cfg->lut_id != 0 && cfg->lut_strength > 0.01) {
        double k = cfg->lut_strength;
        uint8_t *y_plane = buf;
        uint8_t *u_plane = buf + y_size;
        uint8_t *v_plane = buf + y_size + uv_size;
        int hw = w / 2;
        int hh = h / 2;
        for (int cy = 0; cy < hh; cy++) {
            int sy = cy * 2;
            for (int cx = 0; cx < hw; cx++) {
                size_t yi = (size_t)sy * (size_t)w + (size_t)(cx * 2);
                size_t uvi = (size_t)cy * (size_t)hw + (size_t)cx;
                double luma = y_plane[yi] / 255.0;
                double u = u_plane[uvi];
                double v = v_plane[uvi];
                if (cfg->lut_id == 1) {
                    /* Teal & Orange */
                    double sh_w = (1.0 - luma) * (1.0 - luma);
                    double hi_w = luma * luma;
                    u += (14.0 * sh_w - 16.0 * hi_w) * k;
                    v += (-14.0 * sh_w + 18.0 * hi_w) * k;
                } else if (cfg->lut_id == 2) {
                    /* Filmic Matte */
                    u += (4.0 * (1.0 - luma) - 5.0 * luma) * k;
                    v += (-3.0 * (1.0 - luma) + 6.0 * luma) * k;
                } else if (cfg->lut_id == 3) {
                    /* Cool Crisp */
                    u += 10.0 * k;
                    v -= 6.0 * k;
                } else if (cfg->lut_id == 5) {
                    /* Golden Hour */
                    u -= (10.0 + 8.0 * luma) * k;
                    v += (10.0 + 8.0 * luma) * k;
                }
                u_plane[uvi] = clamp_u8(u);
                v_plane[uvi] = clamp_u8(v);
            }
        }
        if (cfg->lut_id == 2 || cfg->lut_id == 4) {
            for (size_t i = 0; i < y_size; i++) {
                double yn = y_plane[i] / 255.0;
                if (cfg->lut_id == 2) {
                    /* Lifted blacks + soft highlight rolloff */
                    double yg = 0.05 + yn * 0.90;
                    y_plane[i] = clamp_u8((yn * (1.0 - k) + yg * k) * 255.0);
                } else {
                    /* B&W Noir high contrast */
                    double yg = (yn - 0.5) * 1.25 + 0.5;
                    y_plane[i] = clamp_u8((yn * (1.0 - k) + yg * k) * 255.0);
                }
            }
        }
    }
}

static void apply_sharpness_yu12(uint8_t *y, int w, int h, double strength, uint8_t *tmp) {
    if (strength <= 0.01 || w < 4 || h < 4) return;
    size_t y_size = (size_t)w * (size_t)h;
    memcpy(tmp, y, y_size);
    double s = strength * 0.55;
    for (int row = 1; row < h - 1; row++) {
        const uint8_t *prev = tmp + (size_t)(row - 1) * (size_t)w;
        const uint8_t *cur = tmp + (size_t)row * (size_t)w;
        const uint8_t *next = tmp + (size_t)(row + 1) * (size_t)w;
        uint8_t *dst = y + (size_t)row * (size_t)w;
        for (int col = 1; col < w - 1; col++) {
            int avg = (prev[col] + next[col] + cur[col - 1] + cur[col + 1]) >> 2;
            int val = cur[col] + (int)(s * (cur[col] - avg));
            if (val < 0) val = 0;
            else if (val > 255) val = 255;
            dst[col] = (uint8_t)val;
        }
    }
}

static void box_blur_plane(const uint8_t *src, uint8_t *dst, uint8_t *tmp, int w, int h, int radius) {
    if (radius < 1) {
        memcpy(dst, src, (size_t)w * (size_t)h);
        return;
    }
    int diam = radius * 2 + 1;
    /* Horizontal pass: src -> tmp */
    for (int y = 0; y < h; y++) {
        const uint8_t *srow = src + (size_t)y * (size_t)w;
        uint8_t *drow = tmp + (size_t)y * (size_t)w;
        int sum = 0;
        for (int dx = -radius; dx <= radius; dx++) {
            int sx = dx < 0 ? 0 : (dx >= w ? w - 1 : dx);
            sum += srow[sx];
        }
        drow[0] = (uint8_t)(sum / diam);
        for (int x = 1; x < w; x++) {
            int add_x = x + radius;
            if (add_x >= w) add_x = w - 1;
            int rem_x = x - radius - 1;
            if (rem_x < 0) rem_x = 0;
            sum += srow[add_x] - srow[rem_x];
            drow[x] = (uint8_t)(sum / diam);
        }
    }
    /* Vertical pass: tmp -> dst */
    for (int x = 0; x < w; x++) {
        int sum = 0;
        for (int dy = -radius; dy <= radius; dy++) {
            int sy = dy < 0 ? 0 : (dy >= h ? h - 1 : dy);
            sum += tmp[(size_t)sy * (size_t)w + (size_t)x];
        }
        dst[x] = (uint8_t)(sum / diam);
        for (int y = 1; y < h; y++) {
            int add_y = y + radius;
            if (add_y >= h) add_y = h - 1;
            int rem_y = y - radius - 1;
            if (rem_y < 0) rem_y = 0;
            sum += tmp[(size_t)add_y * (size_t)w + (size_t)x] - tmp[(size_t)rem_y * (size_t)w + (size_t)x];
            dst[(size_t)y * (size_t)w + (size_t)x] = (uint8_t)(sum / diam);
        }
    }
}

static void apply_privacy_yu12(uint8_t *buf, int w, int h, uint8_t *scratch1, uint8_t *scratch2) {
    size_t y_size = (size_t)w * (size_t)h;
    size_t uv_size = y_size / 4;
    int r = w >= 1280 ? 22 : 14;
    box_blur_plane(buf, scratch1, scratch2, w, h, r);
    for (size_t i = 0; i < y_size; i++) {
        buf[i] = (uint8_t)((scratch1[i] * 55) / 100 + 18);
    }
    box_blur_plane(buf + y_size, scratch1, scratch2, w / 2, h / 2, r / 2);
    memcpy(buf + y_size, scratch1, uv_size);
    box_blur_plane(buf + y_size + uv_size, scratch1, scratch2, w / 2, h / 2, r / 2);
    memcpy(buf + y_size + uv_size, scratch1, uv_size);
}

static void apply_bokeh_yu12(uint8_t *buf, int w, int h, const FxConfig *cfg, uint8_t *scratch1, uint8_t *scratch2) {
    if (cfg->bokeh <= 0.01) return;
    int r = (int)(4.0 + cfg->bokeh * (w >= 1280 ? 14.0 : 9.0));
    box_blur_plane(buf, scratch1, scratch2, w, h, r);

    double cx = (0.5 + cfg->face_x * 0.35) * w;
    double cy = (0.45 + cfg->face_y * 0.35) * h;
    double rx = w * 0.28;
    double ry = h * 0.42;
    double inv_rx2 = 1.0 / (rx * rx);
    double inv_ry2 = 1.0 / (ry * ry);

    for (int y = 0; y < h; y++) {
        double dy = y - cy;
        double dy2 = dy * dy * inv_ry2;
        uint8_t *dst = buf + (size_t)y * (size_t)w;
        const uint8_t *blr = scratch1 + (size_t)y * (size_t)w;
        for (int x = 0; x < w; x++) {
            double dx = x - cx;
            double d2 = dx * dx * inv_rx2 + dy2;
            if (d2 > 0.65) {
                double alpha = (d2 - 0.65) / 0.85;
                if (alpha > 1.0) alpha = 1.0;
                alpha *= cfg->bokeh;
                int ia = (int)(alpha * 256.0);
                dst[x] = (uint8_t)((dst[x] * (256 - ia) + blr[x] * ia) >> 8);
            }
        }
    }
}

static void apply_spotlight_yu12(uint8_t *buf, int w, int h, const FxConfig *cfg) {
    if (cfg->spotlight <= 0.01) return;
    double cx = (0.5 + cfg->face_x * 0.35) * w;
    double cy = (0.45 + cfg->face_y * 0.35) * h;
    double rx = w * 0.32;
    double ry = h * 0.46;
    double inv_rx2 = 1.0 / (rx * rx);
    double inv_ry2 = 1.0 / (ry * ry);
    double sp = cfg->spotlight;

    for (int y = 0; y < h; y++) {
        double dy = y - cy;
        double dy2 = dy * dy * inv_ry2;
        uint8_t *row = buf + (size_t)y * (size_t)w;
        for (int x = 0; x < w; x++) {
            double dx = x - cx;
            double d2 = dx * dx * inv_rx2 + dy2;
            double gain = (d2 < 1.0)
                ? (1.0 + sp * 0.14 * (1.0 - d2))
                : (1.0 - sp * 0.34 * ((d2 - 1.0) > 1.0 ? 1.0 : (d2 - 1.0)));
            int v = (int)(row[x] * gain + sp * (d2 < 1.0 ? 6.0 * (1.0 - d2) : 0.0));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            row[x] = (uint8_t)v;
        }
    }
}

static const uint8_t FONT5X7[][5] = {
    {0x00,0x00,0x00,0x00,0x00}, /* space */
    {0x7E,0x11,0x11,0x11,0x7E}, /* A */
    {0x7F,0x49,0x49,0x49,0x36}, /* B */
    {0x3E,0x41,0x41,0x41,0x22}, /* C */
    {0x7F,0x41,0x41,0x22,0x1C}, /* D */
    {0x7F,0x49,0x49,0x49,0x41}, /* E */
    {0x7F,0x09,0x09,0x09,0x01}, /* F */
    {0x3E,0x41,0x49,0x49,0x7A}, /* G */
    {0x7F,0x08,0x08,0x08,0x7F}, /* H */
    {0x00,0x41,0x7F,0x41,0x00}, /* I */
    {0x20,0x40,0x41,0x3F,0x01}, /* J */
    {0x7F,0x08,0x14,0x22,0x41}, /* K */
    {0x7F,0x40,0x40,0x40,0x40}, /* L */
    {0x7F,0x02,0x0C,0x02,0x7F}, /* M */
    {0x7F,0x04,0x08,0x10,0x7F}, /* N */
    {0x3E,0x41,0x41,0x41,0x3E}, /* O */
    {0x7F,0x09,0x09,0x09,0x06}, /* P */
    {0x3E,0x41,0x51,0x21,0x5E}, /* Q */
    {0x7F,0x09,0x19,0x29,0x46}, /* R */
    {0x46,0x49,0x49,0x49,0x31}, /* S */
    {0x01,0x01,0x7F,0x01,0x01}, /* T */
    {0x3F,0x40,0x40,0x40,0x3F}, /* U */
    {0x1F,0x20,0x40,0x20,0x1F}, /* V */
    {0x3F,0x40,0x38,0x40,0x3F}, /* W */
    {0x63,0x14,0x08,0x14,0x63}, /* X */
    {0x07,0x08,0x70,0x08,0x07}, /* Y */
    {0x61,0x51,0x49,0x45,0x43}, /* Z */
    {0x3E,0x51,0x49,0x45,0x3E}, /* 0 */
    {0x00,0x42,0x7F,0x40,0x00}, /* 1 */
    {0x42,0x61,0x51,0x49,0x46}, /* 2 */
    {0x21,0x41,0x45,0x4B,0x31}, /* 3 */
    {0x18,0x14,0x12,0x7F,0x10}, /* 4 */
    {0x27,0x45,0x45,0x45,0x39}, /* 5 */
    {0x3C,0x4A,0x49,0x49,0x30}, /* 6 */
    {0x01,0x71,0x09,0x05,0x03}, /* 7 */
    {0x36,0x49,0x49,0x49,0x36}, /* 8 */
    {0x06,0x49,0x49,0x29,0x1E}, /* 9 */
    {0x08,0x08,0x08,0x08,0x08}, /* - */
    {0x00,0x60,0x60,0x00,0x00}, /* . */
    {0x00,0x36,0x36,0x00,0x00}, /* : */
    {0x20,0x10,0x08,0x04,0x02}, /* / */
};

static int glyph_index(char c) {
    if (c >= 'a' && c <= 'z') c = (char)(c - 'a' + 'A');
    if (c >= 'A' && c <= 'Z') return 1 + (c - 'A');
    if (c >= '0' && c <= '9') return 27 + (c - '0');
    if (c == '-') return 37;
    if (c == '.') return 38;
    if (c == ':') return 39;
    if (c == '/') return 40;
    return 0;
}

static void apply_overlay_yu12(uint8_t *buf, int w, int h, const FxConfig *cfg) {
    if (cfg->overlay_mode == 0) return;
    size_t y_size = (size_t)w * (size_t)h;
    size_t uv_size = y_size / 4;
    uint8_t *u_plane = buf + y_size;
    uint8_t *v_plane = buf + y_size + uv_size;

    if (cfg->overlay_mode == 2) {
        /* Studio Border Frame */
        int bw = w >= 1280 ? 6 : 4;
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                if (x < bw || x >= w - bw || y < bw || y >= h - bw) {
                    buf[(size_t)y * (size_t)w + (size_t)x] = 158;
                    if ((x & 1) == 0 && (y & 1) == 0) {
                        size_t uvi = (size_t)(y / 2) * (size_t)(w / 2) + (size_t)(x / 2);
                        u_plane[uvi] = 115;
                        v_plane[uvi] = 75;
                    }
                }
            }
        }
        return;
    }

    if (cfg->overlay_mode == 1 && cfg->overlay_text[0]) {
        int scale = w >= 1280 ? 3 : 2;
        int text_len = (int)strlen(cfg->overlay_text);
        int pad_x = 12 * scale;
        int pad_y = 6 * scale;
        int box_w = text_len * 6 * scale + pad_x * 2;
        int box_h = 7 * scale + pad_y * 2;
        int x0 = 24;
        int y0 = h - box_h - 24;
        if (x0 + box_w > w - 16) box_w = w - 16 - x0;
        if (y0 < 16 || box_w <= 20) return;

        for (int y = y0; y < y0 + box_h; y++) {
            for (int x = x0; x < x0 + box_w; x++) {
                size_t yi = (size_t)y * (size_t)w + (size_t)x;
                if (x < x0 + 4 * scale) {
                    buf[yi] = 165;
                    if ((x & 1) == 0 && (y & 1) == 0) {
                        size_t uvi = (size_t)(y / 2) * (size_t)(w / 2) + (size_t)(x / 2);
                        u_plane[uvi] = 110;
                        v_plane[uvi] = 68;
                    }
                } else {
                    buf[yi] = (uint8_t)((buf[yi] * 35 + 22 * 65) / 100);
                }
            }
        }

        int tx = x0 + pad_x;
        int ty = y0 + pad_y;
        for (int i = 0; i < text_len; i++) {
            int gi = glyph_index(cfg->overlay_text[i]);
            int gx0 = tx + i * 6 * scale;
            if (gx0 + 5 * scale >= x0 + box_w - 4) break;
            for (int col = 0; col < 5; col++) {
                uint8_t bits = FONT5X7[gi][col];
                for (int row = 0; row < 7; row++) {
                    if (bits & (1 << row)) {
                        for (int sy = 0; sy < scale; sy++) {
                            for (int sx = 0; sx < scale; sx++) {
                                int px = gx0 + col * scale + sx;
                                int py = ty + row * scale + sy;
                                buf[(size_t)py * (size_t)w + (size_t)px] = 245;
                            }
                        }
                    }
                }
            }
        }
    }
}

static void transform_plane(
    const uint8_t *src, int sw, int sh, int src_stride,
    uint8_t *dst, int dw, int dh, int dst_stride,
    int rotation, int mirror
) {
    if (rotation == 0 && !mirror) {
        if (src_stride == dst_stride && sw == dw) {
            memcpy(dst, src, (size_t)dst_stride * (size_t)dh);
        } else {
            for (int y = 0; y < sh; y++) {
                memcpy(dst + y * dst_stride, src + y * src_stride, (size_t)sw);
            }
        }
        return;
    }

    if (rotation == 0 && mirror) {
        for (int dy = 0; dy < dh; dy++) {
            const uint8_t *srow = src + dy * src_stride;
            uint8_t *drow = dst + dy * dst_stride;
            for (int dx = 0; dx < dw; dx++) {
                drow[dx] = srow[sw - 1 - dx];
            }
        }
        return;
    }

    if (rotation == 180) {
        for (int dy = 0; dy < dh; dy++) {
            const uint8_t *srow = src + (sh - 1 - dy) * src_stride;
            uint8_t *drow = dst + dy * dst_stride;
            if (mirror) {
                memcpy(drow, srow, (size_t)dw);
            } else {
                for (int dx = 0; dx < dw; dx++) {
                    drow[dx] = srow[sw - 1 - dx];
                }
            }
        }
        return;
    }

    if (rotation == 90) {
        for (int dy = 0; dy < dh; dy++) {
            uint8_t *drow = dst + dy * dst_stride;
            for (int dx = 0; dx < dw; dx++) {
                int sy = mirror ? dx : (sh - 1 - dx);
                drow[dx] = src[sy * src_stride + dy];
            }
        }
        return;
    }

    /* rotation == 270 */
    for (int dy = 0; dy < dh; dy++) {
        uint8_t *drow = dst + dy * dst_stride;
        int sx = sw - 1 - dy;
        for (int dx = 0; dx < dw; dx++) {
            int sy = mirror ? (sh - 1 - dx) : dx;
            drow[dx] = src[sy * src_stride + sx];
        }
    }
}

static void fill_yu12_black(uint8_t *buf, int w, int h) {
    size_t y_size = (size_t)w * (size_t)h;
    size_t uv_size = y_size / 4;
    memset(buf, 16, y_size);
    memset(buf + y_size, 128, uv_size * 2);
}

typedef struct {
    void *start;
    size_t length;
} MmapBuffer;

static int write_all(int fd, const uint8_t *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, buf + off, len - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        off += (size_t)n;
    }
    return 0;
}

static int open_output_device(const char *path, int *w_io, int *h_io) {
    int fd = open(path, O_RDWR);
    if (fd < 0) {
        perror("open output device");
        return -1;
    }

    int w = *w_io;
    int h = *h_io;
    struct v4l2_format fmt;
    int sfmt_ok = 0;
    for (int attempt = 0; attempt < 20; attempt++) {
        memset(&fmt, 0, sizeof(fmt));
        fmt.type = V4L2_BUF_TYPE_VIDEO_OUTPUT;
        fmt.fmt.pix.width = (uint32_t)w;
        fmt.fmt.pix.height = (uint32_t)h;
        fmt.fmt.pix.pixelformat = V4L2_PIX_FMT_YUV420;
        fmt.fmt.pix.field = V4L2_FIELD_NONE;
        fmt.fmt.pix.bytesperline = (uint32_t)w;
        fmt.fmt.pix.sizeimage = (uint32_t)(w * h * 3 / 2);
        fmt.fmt.pix.colorspace = V4L2_COLORSPACE_SRGB;

        if (xioctl(fd, VIDIOC_S_FMT, &fmt) == 0) {
            sfmt_ok = 1;
            break;
        }
        if (errno != EBUSY) {
            perror("VIDIOC_S_FMT output");
            close(fd);
            return -1;
        }
        sleep_ms(100);
    }

    if (!sfmt_ok) {
        struct v4l2_format cur;
        memset(&cur, 0, sizeof(cur));
        cur.type = V4L2_BUF_TYPE_VIDEO_OUTPUT;
        if (xioctl(fd, VIDIOC_G_FMT, &cur) == 0 &&
            cur.fmt.pix.pixelformat == V4L2_PIX_FMT_YUV420 &&
            cur.fmt.pix.width >= 16 && cur.fmt.pix.height >= 16) {
            *w_io = even_clamp((int)cur.fmt.pix.width, 160, 4096);
            *h_io = even_clamp((int)cur.fmt.pix.height, 120, 4096);
            fprintf(stderr, "Output device busy; reusing existing %dx%d YU12 format\n", *w_io, *h_io);
            fflush(stderr);
        } else {
            perror("VIDIOC_S_FMT output (busy)");
            close(fd);
            return -1;
        }
    }
    return fd;
}

int main(int argc, char **argv) {
    if (argc < 6) {
        fprintf(stderr, "Usage: %s <input_dev> <output_dev1[,output_dev2,...]> <out_w> <out_h> <control_file> [preview_sock] [stats_file]\n", argv[0]);
        return 1;
    }

    const char *in_path = argv[1];
    const char *out_spec = argv[2];
    int out_w = even_clamp(atoi(argv[3]), 160, 4096);
    int out_h = even_clamp(atoi(argv[4]), 120, 4096);
    const char *ctrl_path = argv[5];
    const char *preview_sock_path = argc >= 7 && argv[6][0] ? argv[6] : NULL;
    const char *stats_path = argc >= 8 && argv[7][0] ? argv[7] : NULL;

    struct sigaction sa_stop = {0};
    sa_stop.sa_handler = handle_stop;
    sigaction(SIGTERM, &sa_stop, NULL);
    sigaction(SIGINT, &sa_stop, NULL);

    struct sigaction sa_rel = {0};
    sa_rel.sa_handler = handle_release;
    sigaction(SIGUSR1, &sa_rel, NULL);

    struct sigaction sa_res = {0};
    sa_res.sa_handler = handle_resume;
    sigaction(SIGUSR2, &sa_res, NULL);

    int out_fds[MAX_OUT_DEVS];
    int out_count = 0;
    char *out_spec_dup = strdup(out_spec);
    if (!out_spec_dup) return 1;
    char *saveptr = NULL;
    for (char *tok = strtok_r(out_spec_dup, ",", &saveptr); tok && out_count < MAX_OUT_DEVS; tok = strtok_r(NULL, ",", &saveptr)) {
        if (!tok[0]) continue;
        int dev_w = out_w;
        int dev_h = out_h;
        int fd = open_output_device(tok, &dev_w, &dev_h);
        if (fd >= 0) {
            if (out_count == 0) {
                out_w = dev_w;
                out_h = dev_h;
                out_fds[out_count++] = fd;
            } else if (dev_w == out_w && dev_h == out_h) {
                out_fds[out_count++] = fd;
            } else {
                fprintf(stderr, "Skipping secondary output %s (%dx%d != %dx%d)\n", tok, dev_w, dev_h, out_w, out_h);
                close(fd);
            }
        }
    }
    free(out_spec_dup);
    if (out_count == 0) return 1;

    int preview_srv_fd = create_preview_server(preview_sock_path);
    int preview_client_fd = -1;
    uint64_t last_preview_ms = 0;
    int prev_w = out_w > 640 ? 640 : out_w;
    int prev_h = even_clamp((int)((long long)prev_w * out_h / out_w), 90, 720);
    prev_w = even_clamp(prev_w, 160, 640);
    size_t prev_rgba_size = (size_t)prev_w * (size_t)prev_h * 4;
    uint8_t *prev_rgba = malloc(prev_rgba_size);
    struct SwsContext *prev_sws = NULL;

    size_t out_y_size = (size_t)out_w * (size_t)out_h;
    size_t out_uv_size = out_y_size / 4;
    size_t out_frame_size = out_y_size + out_uv_size * 2;
    uint8_t *out_buf = malloc(out_frame_size);
    uint8_t *fx_scratch1 = malloc(out_y_size);
    uint8_t *fx_scratch2 = malloc(out_y_size);
    if (!out_buf || !prev_rgba || !fx_scratch1 || !fx_scratch2) {
        free(out_buf);
        free(prev_rgba);
        free(fx_scratch1);
        free(fx_scratch2);
        for (int i = 0; i < out_count; i++) close(out_fds[i]);
        if (preview_client_fd >= 0) close(preview_client_fd);
        if (preview_srv_fd >= 0) close(preview_srv_fd);
        if (preview_sock_path) unlink(preview_sock_path);
        return 1;
    }
    fill_yu12_black(out_buf, out_w, out_h);

    FxConfig cfg = {
        .zoom = 1.0,
        .pan_x = 0.0,
        .pan_y = 0.0,
        .mirror = 0,
        .rotation = 0,
        .brightness = 0.0,
        .contrast = 1.0,
        .saturation = 1.0,
        .tone_boost = 0.0,
        .temperature = 0.0,
        .tint = 0.0,
        .gamma = 1.0,
        .sharpness = 0.0,
        .lut_id = 0,
        .lut_strength = 1.0,
        .privacy = 0,
        .bokeh = 0.0,
        .spotlight = 0.0,
        .face_x = 0.0,
        .face_y = 0.0,
        .overlay_mode = 0,
        .overlay_text = "",
        .has_mtime = 0,
    };
    rebuild_luts(&cfg);
    load_fx_config(ctrl_path, &cfg);

    uint8_t *rot_buf = NULL;
    size_t rot_buf_cap = 0;

    struct SwsContext *sws = NULL;
    int cached_cw = 0, cached_ch = 0, cached_fw = 0, cached_fh = 0;
    int prev_in_w = 0, prev_in_h = 0, format_wait_attempts = 0;
    uint64_t stat_last_ms = monotonic_ms();
    uint64_t stat_frames = 0;
    uint64_t stat_dropped = 0;

    while (g_running) {
        while (g_running && g_hold_input) {
            sleep_ms(20);
        }
        if (!g_running) break;
        g_release_input = 0;
        load_fx_config(ctrl_path, &cfg);

        int in_fd = open(in_path, O_RDWR | O_NONBLOCK);
        if (in_fd < 0) {
            sleep_ms(50);
            continue;
        }

        struct v4l2_format in_fmt;
        memset(&in_fmt, 0, sizeof(in_fmt));
        in_fmt.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        if (xioctl(in_fd, VIDIOC_G_FMT, &in_fmt) < 0 ||
            in_fmt.fmt.pix.pixelformat != V4L2_PIX_FMT_YUV420 ||
            in_fmt.fmt.pix.width < 16 || in_fmt.fmt.pix.height < 16) {
            close(in_fd);
            sleep_ms(50);
            continue;
        }

        int in_w = (int)in_fmt.fmt.pix.width;
        int in_h = (int)in_fmt.fmt.pix.height;
        if (cfg.expected_in_w > 0 && cfg.expected_in_h > 0 &&
            (cfg.expected_in_w != prev_in_w || cfg.expected_in_h != prev_in_h) &&
            !((in_w == cfg.expected_in_w && in_h == cfg.expected_in_h) ||
              (in_w == cfg.expected_in_h && in_h == cfg.expected_in_w)) &&
            format_wait_attempts < 80) {
            close(in_fd);
            format_wait_attempts++;
            sleep_ms(25);
            continue;
        }
        format_wait_attempts = 0;
        prev_in_w = in_w;
        prev_in_h = in_h;
        size_t in_y_size = (size_t)in_w * (size_t)in_h;
        size_t in_uv_size = in_y_size / 4;
        size_t needed_rot = in_y_size + in_uv_size * 2;
        if (needed_rot > rot_buf_cap) {
            uint8_t *nb = realloc(rot_buf, needed_rot);
            if (!nb) {
                close(in_fd);
                break;
            }
            rot_buf = nb;
            rot_buf_cap = needed_rot;
        }

        struct v4l2_requestbuffers req;
        memset(&req, 0, sizeof(req));
        req.count = 4;
        req.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        req.memory = V4L2_MEMORY_MMAP;
        if (xioctl(in_fd, VIDIOC_REQBUFS, &req) < 0 || req.count == 0) {
            close(in_fd);
            sleep_ms(50);
            continue;
        }

        MmapBuffer *bufs = calloc(req.count, sizeof(MmapBuffer));
        if (!bufs) {
            close(in_fd);
            break;
        }

        int mapped = 1;
        for (uint32_t i = 0; i < req.count; i++) {
            struct v4l2_buffer buf;
            memset(&buf, 0, sizeof(buf));
            buf.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
            buf.memory = V4L2_MEMORY_MMAP;
            buf.index = i;
            if (xioctl(in_fd, VIDIOC_QUERYBUF, &buf) < 0) {
                mapped = 0;
                break;
            }
            bufs[i].length = buf.length;
            bufs[i].start = mmap(NULL, buf.length, PROT_READ | PROT_WRITE, MAP_SHARED, in_fd, buf.m.offset);
            if (bufs[i].start == MAP_FAILED) {
                bufs[i].start = NULL;
                mapped = 0;
                break;
            }
            if (xioctl(in_fd, VIDIOC_QBUF, &buf) < 0) {
                mapped = 0;
                break;
            }
        }

        enum v4l2_buf_type type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        if (!mapped || xioctl(in_fd, VIDIOC_STREAMON, &type) < 0) {
            for (uint32_t i = 0; i < req.count; i++) {
                if (bufs[i].start) munmap(bufs[i].start, bufs[i].length);
            }
            free(bufs);
            close(in_fd);
            sleep_ms(50);
            continue;
        }

        while (g_running && !g_release_input) {
            struct pollfd pfd = { .fd = in_fd, .events = POLLIN };
            int pr = poll(&pfd, 1, 200);
            if (pr < 0) {
                if (errno == EINTR) continue;
                break;
            }
            if (pr == 0) continue;
            if (pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) break;
            if (!(pfd.revents & POLLIN)) continue;

            struct v4l2_buffer buf;
            memset(&buf, 0, sizeof(buf));
            buf.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
            buf.memory = V4L2_MEMORY_MMAP;
            if (xioctl(in_fd, VIDIOC_DQBUF, &buf) < 0) {
                if (errno == EAGAIN) continue;
                break;
            }

            if (buf.index < req.count && buf.bytesused >= needed_rot) {
                load_fx_config(ctrl_path, &cfg);

                const uint8_t *src_y = (const uint8_t *)bufs[buf.index].start;
                const uint8_t *src_u = src_y + in_y_size;
                const uint8_t *src_v = src_u + in_uv_size;

                int rot = cfg.rotation;
                int mir = cfg.mirror;
                double zoom = cfg.zoom;

                int rot_w = (rot == 90 || rot == 270) ? in_h : in_w;
                int rot_h = (rot == 90 || rot == 270) ? in_w : in_h;

                if (zoom <= 1.001 && cfg.aspect_mode == 0 && rot_w == out_w && rot_h == out_h) {
                    transform_plane(src_y, in_w, in_h, in_w, out_buf, out_w, out_h, out_w, rot, mir);
                    transform_plane(src_u, in_w / 2, in_h / 2, in_w / 2, out_buf + out_y_size, out_w / 2, out_h / 2, out_w / 2, rot, mir);
                    transform_plane(src_v, in_w / 2, in_h / 2, in_w / 2, out_buf + out_y_size + out_uv_size, out_w / 2, out_h / 2, out_w / 2, rot, mir);
                } else {
                    uint8_t *ry = rot_buf;
                    uint8_t *ru = ry + in_y_size;
                    uint8_t *rv = ru + in_uv_size;

                    transform_plane(src_y, in_w, in_h, in_w, ry, rot_w, rot_h, rot_w, rot, mir);
                    transform_plane(src_u, in_w / 2, in_h / 2, in_w / 2, ru, rot_w / 2, rot_h / 2, rot_w / 2, rot, mir);
                    transform_plane(src_v, in_w / 2, in_h / 2, in_w / 2, rv, rot_w / 2, rot_h / 2, rot_w / 2, rot, mir);

                    int crop_w = even_clamp((int)(rot_w / zoom + 0.5), 16, rot_w);
                    int crop_h = even_clamp((int)(rot_h / zoom + 0.5), 16, rot_h);
                    if (cfg.aspect_mode != 0) {
                        double target_ar = cfg.aspect_mode == 1 ? (4.0 / 3.0) : (cfg.aspect_mode == 2 ? 1.0 : (9.0 / 16.0));
                        double cur_ar = (double)crop_w / (double)crop_h;
                        if (cur_ar > target_ar) {
                            crop_w = even_clamp((int)(crop_h * target_ar + 0.5), 16, crop_w);
                        } else if (cur_ar < target_ar) {
                            crop_h = even_clamp((int)(crop_w / target_ar + 0.5), 16, crop_h);
                        }
                    }
                    int max_crop_x = rot_w - crop_w;
                    int max_crop_y = rot_h - crop_h;
                    int crop_x = even_clamp((int)((max_crop_x * 0.5) * (1.0 + cfg.pan_x)), 0, max_crop_x);
                    int crop_y = even_clamp((int)((max_crop_y * 0.5) * (1.0 + cfg.pan_y)), 0, max_crop_y);

                    int fit_w, fit_h, off_x, off_y;
                    if ((long long)crop_w * out_h == (long long)crop_h * out_w) {
                        fit_w = out_w;
                        fit_h = out_h;
                        off_x = 0;
                        off_y = 0;
                    } else if ((long long)crop_w * out_h < (long long)crop_h * out_w) {
                        fit_h = out_h;
                        fit_w = even_clamp((int)((long long)out_h * crop_w / crop_h), 16, out_w);
                        off_x = even_clamp((out_w - fit_w) / 2, 0, out_w - fit_w);
                        off_y = 0;
                    } else {
                        fit_w = out_w;
                        fit_h = even_clamp((int)((long long)out_w * crop_h / crop_w), 16, out_h);
                        off_x = 0;
                        off_y = even_clamp((out_h - fit_h) / 2, 0, out_h - fit_h);
                    }

                    if (!sws || cached_cw != crop_w || cached_ch != crop_h || cached_fw != fit_w || cached_fh != fit_h) {
                        if (sws) sws_freeContext(sws);
                        sws = sws_getContext(
                            crop_w, crop_h, AV_PIX_FMT_YUV420P,
                            fit_w, fit_h, AV_PIX_FMT_YUV420P,
                            SWS_FAST_BILINEAR, NULL, NULL, NULL
                        );
                        cached_cw = crop_w;
                        cached_ch = crop_h;
                        cached_fw = fit_w;
                        cached_fh = fit_h;
                        if (fit_w < out_w || fit_h < out_h) {
                            fill_yu12_black(out_buf, out_w, out_h);
                        }
                    }

                    if (sws) {
                        const uint8_t *src_slices[3] = {
                            ry + (size_t)crop_y * rot_w + crop_x,
                            ru + (size_t)(crop_y / 2) * (rot_w / 2) + (crop_x / 2),
                            rv + (size_t)(crop_y / 2) * (rot_w / 2) + (crop_x / 2),
                        };
                        int src_strides[3] = { rot_w, rot_w / 2, rot_w / 2 };

                        uint8_t *dst_slices[3] = {
                            out_buf + (size_t)off_y * out_w + off_x,
                            out_buf + out_y_size + (size_t)(off_y / 2) * (out_w / 2) + (off_x / 2),
                            out_buf + out_y_size + out_uv_size + (size_t)(off_y / 2) * (out_w / 2) + (off_x / 2),
                        };
                        int dst_strides[3] = { out_w, out_w / 2, out_w / 2 };

                        sws_scale(sws, src_slices, src_strides, 0, crop_h, dst_slices, dst_strides);
                    }
                }

                apply_luts_yu12(out_buf, out_w, out_h, &cfg);
                apply_sharpness_yu12(out_buf, out_w, out_h, cfg.sharpness, fx_scratch1);
                apply_bokeh_yu12(out_buf, out_w, out_h, &cfg, fx_scratch1, fx_scratch2);
                apply_spotlight_yu12(out_buf, out_w, out_h, &cfg);
                if (cfg.privacy) {
                    apply_privacy_yu12(out_buf, out_w, out_h, fx_scratch1, fx_scratch2);
                } else {
                    apply_overlay_yu12(out_buf, out_w, out_h, &cfg);
                }
                for (int i = 0; i < out_count; i++) {
                    if (write_all(out_fds[i], out_buf, out_frame_size) < 0) {
                        stat_dropped++;
                    }
                }
                stat_frames++;
                if (stats_path) {
                    uint64_t now_stat_ms = monotonic_ms();
                    uint64_t elapsed = now_stat_ms - stat_last_ms;
                    if (elapsed >= 1000) {
                        double actual_fps = (double)stat_frames * 1000.0 / (double)elapsed;
                        FILE *sfp = fopen(stats_path, "w");
                        if (sfp) {
                            fprintf(sfp, "fps=%.1f\ndropped=%llu\n", actual_fps, (unsigned long long)stat_dropped);
                            fclose(sfp);
                        }
                        stat_frames = 0;
                        stat_last_ms = now_stat_ms;
                    }
                }

                if (preview_srv_fd >= 0) {
                    int acc = accept(preview_srv_fd, NULL, NULL);
                    if (acc >= 0) {
                        int sndbuf = 2 * 1024 * 1024;
                        setsockopt(acc, SOL_SOCKET, SO_SNDBUF, &sndbuf, sizeof(sndbuf));
                        if (preview_client_fd >= 0) close(preview_client_fd);
                        preview_client_fd = acc;
                    }
                    if (preview_client_fd >= 0) {
                        uint64_t now_ms = monotonic_ms();
                        if (now_ms - last_preview_ms >= 30) {
                            if (!prev_sws) {
                                prev_sws = sws_getContext(
                                    out_w, out_h, AV_PIX_FMT_YUV420P,
                                    prev_w, prev_h, AV_PIX_FMT_RGBA,
                                    SWS_FAST_BILINEAR, NULL, NULL, NULL
                                );
                            }
                            if (prev_sws) {
                                const uint8_t *src_slices[3] = {
                                    out_buf,
                                    out_buf + out_y_size,
                                    out_buf + out_y_size + out_uv_size,
                                };
                                int src_strides[3] = { out_w, out_w / 2, out_w / 2 };
                                uint8_t *dst_slices[1] = { prev_rgba };
                                int dst_strides[1] = { prev_w * 4 };
                                sws_scale(prev_sws, src_slices, src_strides, 0, out_h, dst_slices, dst_strides);
                                int sres = send_preview_frame(preview_client_fd, (uint32_t)prev_w, (uint32_t)prev_h, prev_rgba, prev_rgba_size);
                                if (sres < 0) {
                                    close(preview_client_fd);
                                    preview_client_fd = -1;
                                } else {
                                    last_preview_ms = now_ms;
                                }
                            }
                        }
                    }
                }
            }

            if (xioctl(in_fd, VIDIOC_QBUF, &buf) < 0) {
                break;
            }
        }

        xioctl(in_fd, VIDIOC_STREAMOFF, &type);
        for (uint32_t i = 0; i < req.count; i++) {
            if (bufs[i].start) munmap(bufs[i].start, bufs[i].length);
        }
        free(bufs);
        memset(&req, 0, sizeof(req));
        req.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        req.memory = V4L2_MEMORY_MMAP;
        xioctl(in_fd, VIDIOC_REQBUFS, &req);
        close(in_fd);
    }

    if (sws) sws_freeContext(sws);
    if (prev_sws) sws_freeContext(prev_sws);
    free(rot_buf);
    free(out_buf);
    free(fx_scratch1);
    free(fx_scratch2);
    free(prev_rgba);
    for (int i = 0; i < out_count; i++) close(out_fds[i]);
    if (preview_client_fd >= 0) close(preview_client_fd);
    if (preview_srv_fd >= 0) close(preview_srv_fd);
    if (preview_sock_path) unlink(preview_sock_path);
    if (stats_path) unlink(stats_path);
    return 0;
}
