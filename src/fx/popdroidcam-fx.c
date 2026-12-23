#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <fcntl.h>
#include <linux/videodev2.h>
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

static void handle_stop(int sig) {
    (void)sig;
    g_running = 0;
}

static void handle_release(int sig) {
    (void)sig;
    g_release_input = 1;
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
    int mirror;
    int rotation;
    double brightness;
    double contrast;
    double saturation;
    double tone_boost;
    int y_lut_active;
    int uv_lut_active;
    uint8_t y_lut[256];
    uint8_t uv_lut[256];
    long mtime_sec;
    long mtime_nsec;
    int has_mtime;
} FxConfig;

static void rebuild_luts(FxConfig *cfg) {
    cfg->y_lut_active = (cfg->brightness != 0.0 || cfg->contrast != 1.0 || cfg->tone_boost > 0.001);
    cfg->uv_lut_active = (cfg->saturation != 1.0);

    for (int i = 0; i < 256; i++) {
        double yn = i / 255.0;
        if (cfg->tone_boost > 0.001) {
            double inv = 1.0 - yn;
            yn = yn + (cfg->tone_boost * 0.45) * yn * inv * inv;
            if (yn > 1.0) yn = 1.0;
        }
        double yv = (yn * 255.0 - 128.0) * cfg->contrast + 128.0 + cfg->brightness;
        cfg->y_lut[i] = clamp_u8(yv);

        double uv = (i - 128.0) * cfg->saturation + 128.0;
        cfg->uv_lut[i] = clamp_u8(uv);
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
    int mirror = cfg->mirror;
    int rotation = cfg->rotation;
    double brightness = cfg->brightness;
    double contrast = cfg->contrast;
    double saturation = cfg->saturation;
    double tone_boost = cfg->tone_boost;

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
        }
    }
    fclose(fp);

    cfg->zoom = zoom;
    cfg->mirror = mirror;
    cfg->rotation = rotation;
    cfg->brightness = brightness;
    cfg->contrast = contrast;
    cfg->saturation = saturation;
    cfg->tone_boost = tone_boost;
    cfg->mtime_sec = st.st_mtim.tv_sec;
    cfg->mtime_nsec = st.st_mtim.tv_nsec;
    cfg->has_mtime = 1;
    rebuild_luts(cfg);
}

static void apply_luts_yu12(uint8_t *buf, size_t y_size, size_t uv_size, const FxConfig *cfg) {
    if (cfg->y_lut_active) {
        const uint8_t *lut = cfg->y_lut;
        for (size_t i = 0; i < y_size; i++) {
            buf[i] = lut[buf[i]];
        }
    }
    if (cfg->uv_lut_active) {
        const uint8_t *lut = cfg->uv_lut;
        uint8_t *uv = buf + y_size;
        size_t total_uv = uv_size * 2;
        for (size_t i = 0; i < total_uv; i++) {
            uv[i] = lut[uv[i]];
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
    if (!out_buf || !prev_rgba) {
        free(out_buf);
        free(prev_rgba);
        for (int i = 0; i < out_count; i++) close(out_fds[i]);
        if (preview_client_fd >= 0) close(preview_client_fd);
        if (preview_srv_fd >= 0) close(preview_srv_fd);
        if (preview_sock_path) unlink(preview_sock_path);
        return 1;
    }
    fill_yu12_black(out_buf, out_w, out_h);

    FxConfig cfg = {
        .zoom = 1.0,
        .mirror = 0,
        .rotation = 0,
        .brightness = 0.0,
        .contrast = 1.0,
        .saturation = 1.0,
        .tone_boost = 0.0,
        .has_mtime = 0,
    };
    rebuild_luts(&cfg);
    load_fx_config(ctrl_path, &cfg);

    uint8_t *rot_buf = NULL;
    size_t rot_buf_cap = 0;

    struct SwsContext *sws = NULL;
    int cached_cw = 0, cached_ch = 0, cached_fw = 0, cached_fh = 0;
    uint64_t stat_last_ms = monotonic_ms();
    uint64_t stat_frames = 0;
    uint64_t stat_dropped = 0;

    while (g_running) {
        g_release_input = 0;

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

                if (zoom <= 1.001 && rot_w == out_w && rot_h == out_h) {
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
                    int crop_x = even_clamp((rot_w - crop_w) / 2, 0, rot_w - crop_w);
                    int crop_y = even_clamp((rot_h - crop_h) / 2, 0, rot_h - crop_h);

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

                apply_luts_yu12(out_buf, out_y_size, out_uv_size, &cfg);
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
    free(prev_rgba);
    for (int i = 0; i < out_count; i++) close(out_fds[i]);
    if (preview_client_fd >= 0) close(preview_client_fd);
    if (preview_srv_fd >= 0) close(preview_srv_fd);
    if (preview_sock_path) unlink(preview_sock_path);
    if (stats_path) unlink(stats_path);
    return 0;
}
