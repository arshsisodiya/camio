# Camio

**A Camo Studio alternative for Linux (with Windows 11 support) — turn your Android phone into a high-quality studio webcam.**

> **Built on [PopDroidCam](https://github.com/MaxySpark/PopDroidCam)**: Camio extends the PopDroidCam base with a native Linux C/libswscale Studio FX pipeline, on-device camera sensor controls, color LUTs, portrait bokeh, local recording, and Thermal Guard.

No Android app installation is required. Works over USB or Wi-Fi with 1080p, 4K, 60fps+ high-speed modes, H.264/H.265 streaming, and full Studio controls. Windows output currently uses OBS Virtual Camera.

![Camio Studio](images/camio-home.png)

## Features

### Studio FX Pipeline (Linux)
- **Color & Tone Grading** - Real-time Brightness, Contrast, Saturation, White Balance, Gamma, and Sharpness via the native `camio-fx` pipeline (`Camio-Raw` → `Camio`)
- **Color LUTs & Looks** - Built-in presets (`teal_orange`, `filmic`, `cool_crisp`, `bw_noir`, `golden`) with adjustable strength
- **Framing & Pan/Zoom** - Continuous digital zoom with Pan X / Pan Y positioning, rotation (0°/90°/180°/270°), and horizontal mirroring
- **Portrait Bokeh & Spotlight** - Software background blur and subject spotlight/vignette
- **Privacy Curtain & Overlay** - Instant privacy freeze/curtain mode and customizable text watermark overlay
- **Multi-Output Virtual Cameras** - Supports multiple `v4l2loopback` outputs (`Camio`, `Camio-2`, `Camio-Raw`) plus an internal low-latency FX preview stream

### Camera & Hardware Controls
- **1-Click Lens Pills** - Automatic multi-lens detection with HAL clone deduplication (`1x Main`, `0.5x Ultra-Wide`, `Telephoto`, `Front`)
- **Tap-to-Focus & AE/AF Metering** - Click directly on the live preview to focus and meter on a region, or reset metering
- **On-Device Sensor Controls** - Adjust Exposure Compensation, ISO, Shutter Speed, Manual Focus, Torch/Flash, and AE/AWB lock over a custom `scrcpy-server` control socket
- **4K, 60fps+ High-Speed & H.265** - Supports 720p, 1080p, 4K, custom `WxH` resolutions, 60fps+ high-speed modes, H.264/H.265 codecs, and `low` / `medium` / `high` / `ultra` bitrate presets
- **Power Saving** - `stayAwake` and `turnScreenOff` options to keep the phone awake while turning off its screen during long calls

### Recording, Profiles & Protection
- **Snapshots & Local Video Recording** - Instant PNG snapshots (`Pictures/Camio/`) and configurable MP4, MKV, or WebM local recordings (`Videos/Camio/`)
- **Thermal Guard** - Real-time phone battery temperature and Android `thermalservice` throttling monitor with an automatic step-down ladder (with hysteresis and cooldown) to prevent overheating
- **Studio Profiles & Custom Scenes** - Save and recall complete camera + FX configurations and custom scenes

### Connectivity & Interfaces
- **Zero Phone App Required** - Just enable USB or Wireless debugging
- **USB & Wi-Fi with Live Tracking** - Real-time `adb track-devices` updates, device model names, and a live Wireless ADB TCP latency meter
- **QR Code & mDNS Pairing** - Scan a terminal or desktop QR code for automatic wireless discovery and pairing
- **4 Interfaces** - Electron Desktop Studio (with Dark/Light themes, System Tray, and Phone Setup Onboarding), Web GUI, Ink React TUI, and Bash/Node CLI
- **Works Everywhere** - Zoom, Google Meet, Microsoft Teams, OBS Studio, Chrome, Firefox, Discord

## Install Without Cloning

Open [GitHub Releases](https://github.com/arshsisodiya/camio/releases) and choose the newest release.

| System | Use |
|--------|-----|
| Windows 11 x64 | `Camio.Setup.<version>.exe` |
| Debian, Ubuntu, Pop!_OS | `camio_<version>_amd64.deb` or the install script |
| Arch Linux | Install script (recommended) or `Camio-<version>.AppImage` |
| Other x86_64 Linux | `Camio-<version>.AppImage` |

The install script performs a complete Linux setup and gives you the desktop app, CLI, and TUI. Downloaded Linux packages contain the desktop app, but require ADB, scrcpy, and v4l2loopback on the host.

### Windows 11 x64

1. Install [OBS Studio](https://obsproject.com/).
2. Download `Camio.Setup.<version>.exe` from [Releases](https://github.com/arshsisodiya/camio/releases).
3. Run the installer. If SmartScreen appears, choose More info > Run anyway; the installer is currently unsigned.
4. Enable USB debugging on the phone, connect it with a data-capable USB cable, and approve the phone's authorization prompt.
5. Open Camio and follow the [one-time OBS setup](#configure-obs-once).

The Windows installer already includes ADB, scrcpy, and their required DLLs. No repository clone, Node.js, or pnpm is needed. Open a new Command Prompt after installation to use `camio help`, `camio devices`, `camio start`, `camio status`, and `camio stop`.

### Linux Install Script (Recommended)

The following command supports Arch Linux, Debian, Ubuntu, and Pop!_OS. It downloads Camio into `~/.local/camio`; you do not need to clone the repository yourself.

```bash
curl -fsSL https://raw.githubusercontent.com/arshsisodiya/camio/main/install.sh | bash
```

If Git is not installed yet, install it first:

```bash
# Arch Linux
sudo pacman -S --needed git

# Debian, Ubuntu, or Pop!_OS
sudo apt install git
```

Restart the terminal after installation, then run:

```bash
camio desktop
```

Use `camio start` instead if you prefer the CLI.

### Arch Linux AppImage

Use the AppImage, not the `.deb`, on Arch Linux. Install its host dependencies first. Replace `linux-headers` with the headers package matching an LTS, Zen, or Hardened kernel.

```bash
sudo pacman -Syu --needed \
    alsa-lib android-tools gtk3 libnotify libsecret libxss libxtst nss scrcpy \
    v4l2loopback-dkms v4l2loopback-utils xdg-utils linux-headers
sudo modprobe v4l2loopback card_label="Camio" exclusive_caps=1

chmod +x ~/Downloads/Camio-*.AppImage
~/Downloads/Camio-*.AppImage
```

Reboot before loading v4l2loopback if `pacman -Syu` upgrades the kernel.

### Debian Package

Download the `.deb` from [Releases](https://github.com/arshsisodiya/camio/releases), then install it with APT so system package dependencies are resolved:

```bash
cd ~/Downloads
sudo apt install ./camio_*_amd64.deb
```

ADB, scrcpy 2.x or newer, and v4l2loopback must also be installed. See [Manual Prerequisites](#manual-prerequisites), or use the [install script](#linux-install-script-recommended) on distributions whose repository has an older scrcpy release.

### Linux AppImage

After installing the same Linux host dependencies, download the AppImage from [Releases](https://github.com/arshsisodiya/camio/releases) and run:

```bash
chmod +x ~/Downloads/Camio-*.AppImage
~/Downloads/Camio-*.AppImage
```

### First Run

1. Enable Developer options and USB debugging on the Android phone.
2. Connect the phone with a data-capable USB cable.
3. Unlock the phone and approve its `Allow USB debugging?` prompt.
4. Open Camio, refresh devices, select the phone, and detect cameras.
5. Start the camera.
6. On Linux, select `Camio` in your calling app. On Windows, route it through [OBS Virtual Camera](#configure-obs-once).

## Prerequisites

### System Requirements

| Requirement | Details |
|-------------|---------|
| **OS** | Arch Linux, Pop!_OS 22.04, Ubuntu 22.04+, or Debian 12+ |
| **Kernel** | v4l2loopback support (most modern kernels) |
| **Architecture** | x86_64 (amd64) |

The Windows desktop release requires Windows 11 x64 and OBS Studio. Windows 10, Windows ARM64, and a native Windows virtual camera are not supported yet.

### Phone Requirements

| Requirement | Details |
|-------------|---------|
| **Android Version** | Android 12+ recommended (for wireless debugging QR pairing) |
| **Developer Options** | Must be enabled |
| **USB Debugging** | Required for USB connection |
| **Wireless Debugging** | Required for WiFi connection (Android 11+) |

### Dependencies (installed by `setup.sh`)

| Package | Purpose |
|---------|---------|
| **adb** | Android Debug Bridge for phone communication |
| **scrcpy 2.x+** | Camera capture from Android |
| **v4l2loopback** | Virtual webcam kernel module |
| **ffmpeg** | Video processing |
| **Bun** | TypeScript runtime |
| **pnpm** | Package manager |
| **Electron** | Desktop app framework |

> **Note**: Arch Linux installs scrcpy 4.1 from the official repository. On Debian-based systems, the setup script builds scrcpy 4.1 from source because older repository versions lack camera support.

## Tested Devices

| Device | Model | Back Camera | Front Camera |
|--------|-------|-------------|--------------|
| Samsung Galaxy F62 | SM-E625F | 1920x1080 @ 30fps | 1920x1080 @ 30fps |
| Vivo T4x | - | 4080x3060 @ 30fps | 3264x2448 @ 30fps |

> Run `camio list` to see your phone's capabilities.

## Windows Installation

### Requirements

1. Windows 11 x64.
2. [OBS Studio](https://obsproject.com/) for its virtual camera.
3. USB debugging enabled on the phone for the current ADB-based transport.
4. The phone manufacturer's Windows USB driver if the phone does not appear in `adb devices`.

[Node.js](https://nodejs.org/) and [pnpm](https://pnpm.io/installation) are only required when building from source.

### Build From Source

```powershell
pnpm install
pnpm run dist:win
```

`dist:win` downloads the pinned official scrcpy 4.1 Windows x64 bundle, verifies SHA-256 `5b12172b3264b2889f4583ee64752ce832e29bc8b1089dca81093459697165db`, builds Camio, and creates an NSIS installer in `release/`. The generated installer is currently unsigned, so Windows may show a SmartScreen warning.

For development, run:

```powershell
pnpm run prepare:scrcpy:win
pnpm run desktop:dev
```

Set `CAMIO_BIN_DIR` to use a different scrcpy/ADB directory.

### Connect The Phone

1. Enable Developer options and USB debugging.
2. Connect a data-capable USB cable.
3. Unlock the phone and approve its `Allow USB debugging?` prompt.
4. Open Camio, refresh devices, select the phone, and detect cameras.
5. Start at 1920x1080, 30 fps, Medium (8 Mbps). Increase bitrate only after confirming stable latency.

If no phone appears, run the bundled `adb.exe devices -l` from the installed app's `resources\bin` directory. Install the OEM USB driver when Windows lists no ADB interface. An `unauthorized` device means the approval prompt is still waiting on the phone.

### Configure OBS Once

1. Open OBS and set Settings > Video to 1920x1080 at 30 fps.
2. Add a Window Capture source.
3. Select the window named `Camio Camera`.
4. Fit the source to the canvas.
5. Click Start Virtual Camera.
6. Select `OBS Virtual Camera` in Teams, Zoom, Meet, or another calling app.

Keep the scrcpy camera window open and not minimized. Camio can preview `OBS Virtual Camera` after camera permission is granted.

### Windows Privacy And Firewall

In Settings > Privacy & security > Camera, enable Camera access and Let desktop apps access your camera for OBS, Camio preview, and calling apps. USB ADB does not need an inbound firewall rule. For wireless debugging, allow ADB only on private networks when Windows Defender Firewall prompts; do not expose it on public networks.

### End The Debugging Session

Use Connect > End ADB session before disconnecting. This stops the Camio stream, disconnects wireless ADB, and shuts down the host ADB server. Then disable USB debugging on the phone before opening payment apps.

The current Windows release still requires debugging while streaming. None of the currently targeted phones exposes Android's native USB Webcam mode. The planned no-debug implementation requires a signed Android app that streams over USB tethering; it is not included yet.

## Linux Installation

### One-Line Install (Recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/arshsisodiya/camio/main/install.sh | bash
```

The installer detects Arch Linux and Debian-based distributions automatically. On Arch, it installs official repository packages with `pacman`, including scrcpy, Bun, pnpm, `v4l2loopback-dkms`, and the headers for standard Arch kernels. You do not need to download an AppImage or `.deb` when using this method.

This will:
1. Clone the repository to `~/.local/camio`
2. Run the full setup automatically

### Manual Setup

If you prefer to clone manually:

```bash
git clone https://github.com/arshsisodiya/camio.git ~/.local/camio
cd ~/.local/camio
./setup.sh
```

The setup script:
1. Installs system dependencies (adb, ffmpeg, build tools)
2. Installs v4l2loopback kernel module
3. Installs Bun and pnpm for TypeScript runtime
4. Installs Node.js dependencies (Electron, React, Ink)
5. Installs scrcpy from Arch repositories or builds scrcpy 4.1 on Debian-based systems
6. Builds the desktop app
7. Adds `camio` to your PATH (`~/.local/bin`)
8. Loads the v4l2loopback module

After setup, restart your terminal or run `source ~/.bashrc`.

### Manual Prerequisites

If you prefer manual installation or setup.sh fails:

**Arch Linux:**

```bash
sudo pacman -Syu --needed \
    android-tools bun curl ffmpeg git nodejs pnpm scrcpy unzip \
    v4l2loopback-dkms v4l2loopback-utils linux-headers
sudo modprobe v4l2loopback card_label="Camio" exclusive_caps=1
```

Replace `linux-headers` with `linux-lts-headers`, `linux-zen-headers`, or `linux-hardened-headers` when using that kernel. Reboot first if `pacman -Syu` upgrades the running kernel.

**Debian, Ubuntu, or Pop!_OS:**

```bash
# Install system packages
sudo apt install -y \
    adb ffmpeg v4l2loopback-dkms v4l2loopback-utils \
    libsdl2-2.0-0 libsdl2-dev \
    libavcodec-dev libavdevice-dev libavformat-dev libavutil-dev \
    libswresample-dev libusb-1.0-0-dev \
    gcc git pkg-config meson ninja-build curl unzip

# Install Bun
curl -fsSL https://bun.sh/install | bash

# Install pnpm
curl -fsSL https://get.pnpm.io/install.sh | sh -

# Load v4l2loopback
sudo modprobe v4l2loopback card_label="Camio" exclusive_caps=1
```

Then build scrcpy 4.1 from source (see [scrcpy build instructions](https://github.com/Genymobile/scrcpy/blob/master/doc/linux.md#build)).

## Phone Setup

### Enable Developer Options

1. Go to **Settings → About Phone**
2. Tap **Build Number** 7 times
3. You'll see "You are now a developer!"

### Enable USB Debugging (for USB connection)

1. Go to **Settings → Developer Options**
2. Enable **USB debugging**
3. Connect phone via USB cable
4. Accept the "Allow USB debugging?" prompt on phone

### Enable Wireless Debugging (for WiFi connection)

1. Go to **Settings → Developer Options**
2. Enable **Wireless debugging**
3. Ensure phone and PC are on the same WiFi network

## Usage

### Interface Options

Camio offers four ways to use it:

| Interface | Command | Description |
|-----------|---------|-------------|
| **Desktop App** | `camio desktop` | Electron GUI with live preview |
| **Web GUI** | `camio ui` | Browser-based interface |
| **TUI** | `camio` | Interactive terminal interface |
| **CLI** | `camio start` | Background streaming |

### Desktop App — Camio Studio (Recommended)

```bash
camio desktop
```

Features:
- **Live camera preview** - Real-time preview (including internal FX preview stream on Linux) with click-to-focus / AE-AF metering
- **1-click lens pills** - Automatically detects and labels back, front, wide, ultrawide, and telephoto lenses
- **Studio FX pipeline** - Live Brightness, Contrast, Saturation, White Balance, Gamma, Sharpness, Color LUTs, Pan/Zoom, Portrait Bokeh, Spotlight, Privacy Curtain, and Text Overlay
- **On-device sensor controls** - Exposure, ISO, Shutter Speed, Manual Focus, Torch, and AE/AWB lock
- **Snapshots & Recording** - Capture PNG snapshots to `Pictures/Camio` and record MP4/MKV/WebM video to `Videos/Camio`
- **Thermal Guard** - Live phone battery temperature & throttling monitor with automatic resolution/FPS step-down
- **Profiles, Scenes & Themes** - Save Studio Profiles and Custom Scenes, switch Dark/Light themes, and keep running in the system tray
- **Wi-Fi & QR pairing** - Built-in QR pairing, mDNS discovery, wireless ADB latency meter, and interactive Phone Setup Guide

### Web GUI

```bash
camio ui
```

Opens a browser-based interface at `http://localhost:3847` with similar features to the desktop app.

### TUI (Terminal User Interface)

```bash
camio
```

Interactive terminal interface with:
- **Camera tab**: Select device, camera/lens, resolution, FPS, rotation, mirror
- **Connect tab**: Pair and connect to phones over WiFi
- Device dropdown shows phone model names
- Keyboard shortcuts: `Tab` to switch tabs, `Enter` to select, `r` to refresh, `q` to quit
- Rotation toggle with `Ctrl+T`, Mirror toggle with `Ctrl+M`

### CLI Commands

```bash
# Launch interactive TUI
camio

# Launch desktop GUI app
camio desktop

# Launch web-based GUI
camio ui

# Start camera in background (default: 1080p 30fps back camera)
camio start

# Start with custom settings
camio start --res 4k --fps 30
camio start --res 1080p --fps 30 --camera front
camio start --rotation 90
camio start --mirror on

# Stop camera
camio stop

# Check status
camio status

# List cameras on phone with resolutions
camio list

# List connected devices (shows model names)
camio devices

# Show help
camio help
```

### Wireless Connection

#### Option 1: QR Code Pairing (Easiest)

```bash
camio qr
```

Then on your phone:
1. Go to **Settings → Developer Options → Wireless debugging**
2. Tap **"Pair device with QR code"**
3. Scan the QR code shown in terminal
4. Device auto-connects after pairing!

#### Option 2: Manual Pairing

**Step 1: Enable Wireless debugging on phone**
```
Settings → Developer Options → Wireless debugging → Enable
```

**Step 2: Pair (first-time only)**
```
On phone: Tap "Pair device with pairing code"
Note the IP address, Port, and 6-digit code shown
```
```bash
camio pair <ip> <pairing-port> <code>
# Example: camio pair 192.168.1.100 37123 123456
```

**Step 3: Connect**
```
On phone: Look at the Wireless debugging screen (not pairing)
Note the IP address and Port shown at the top
```
```bash
camio connect <ip> <port>
# Example: camio connect 192.168.1.100 41255
```

**Disconnect:**
```bash
camio disconnect
```

> **Note**: Pairing port and connection port are different! After pairing once, you only need `connect` in the future.

### Start Options

| Option | Values | Default | Description |
|--------|--------|---------|-------------|
| `--res` | `720p`, `1080p`, `4k`, or `WxH` | `1080p` | Video resolution |
| `--fps` | `10`, `15`, `20`, `24`, `30` | `30` | Frame rate |
| `--camera` | `front`, `back` | `back` | Camera facing direction |
| `--camera-id` | `0`, `1`, `2`, etc. | - | Specific camera lens ID |
| `--rotation` | `0`, `90`, `180`, `270` | `0` | Rotate camera output |
| `--mirror` | `off`, `on` | `off` | Mirror/flip video horizontally |
| `--device` | Serial or IP:port | Auto-detect | Select specific phone |

**Resolution presets:**
| Preset | Resolution |
|--------|------------|
| `720p` | 1280x720 |
| `1080p` | 1920x1080 |
| `4k` | 3840x2160 |
| Custom | Any `WxH` (e.g., `4080x3060`) |

> **Tip**: Use `camio list` to see your phone's native camera resolutions and supported FPS values.

### Examples

```bash
# Launch desktop app
camio desktop

# Quick start (1080p, 30fps, back camera)
camio start

# 4K back camera
camio start --res 4k

# Front camera
camio start --camera front

# Specific lens by ID (see 'camio list')
camio start --camera-id 2

# Rotated 90 degrees (portrait to landscape)
camio start --rotation 90

# Mirror video horizontally (useful for front camera)
camio start --mirror on

# Combine options
camio start --res 1080p --fps 30 --camera-id 0 --rotation 90 --mirror on

# Check status / stop
camio status
camio stop
```

### Camera Lens Selection

Phones with multiple cameras (wide, ultrawide, telephoto) expose each as a separate camera ID:

```bash
# List available cameras to see IDs
camio list

# Example output:
#   Camera 0 (back) - Main camera
#   Camera 1 (front) - Selfie camera  
#   Camera 2 (back) - Wide angle
#   Camera 3 (back) - Telephoto

# Use specific camera by ID
camio start --camera-id 0    # Main back camera
camio start --camera-id 2    # Wide angle (if available)
```

> **Note**: `--camera` (back/front) uses the default lens. Use `--camera-id` for specific lens control.

### Camera Rotation

Rotate the camera output to match your physical phone orientation:

```bash
# No rotation (default)
camio start --rotation 0

# Rotate 90° clockwise
camio start --rotation 90

# Rotate 180° (upside down)
camio start --rotation 180

# Rotate 270° (90° counter-clockwise)
camio start --rotation 270
```

In the Desktop/Web/TUI interfaces, use the rotation dropdown or `Ctrl+T` shortcut.

### Video Mirroring

Mirror (flip horizontally) the camera output, useful for front-facing cameras:

```bash
# No mirroring (default)
camio start --mirror off

# Mirror horizontally
camio start --mirror on

# Combine with rotation
camio start --mirror on --rotation 90
```

In the Desktop/Web/TUI interfaces, use the mirror dropdown or `Ctrl+M` shortcut.

### Multiple Devices

When multiple phones are connected, use `--device` to select which one:

```bash
# List connected devices (shows model names)
camio devices

# Example output:
#   SM E625F (192.168.1.94:40679) - device
#   Pixel 7 (10BF54084E002ZB) - device

# Start with specific device (USB)
camio start --device 10BF54084E002ZB

# Start with specific device (WiFi)
camio start --device 192.168.1.100:5555
```

## Using in Apps

After starting the stream, select **"Camio"** as your camera in:

- **Browser** (Chrome, Firefox) - video calls
- **Zoom / Google Meet / Teams**
- **OBS Studio** - Video Capture Device → Camio
- Any app that uses webcam

## Building Desktop Releases

Create distributable packages locally:

```bash
# Build AppImage (portable, runs anywhere)
pnpm run dist:appimage

# Build .deb package (for Debian/Ubuntu)
pnpm run dist:deb

# Build both
pnpm run dist:linux
```

```powershell
# Build the Windows 11 x64 NSIS installer
pnpm run dist:win
```

Output files are created in the `release/` directory.

Pushing a version tag matching `package.json`, such as `v1.1.3`, runs `.github/workflows/release.yml`. GitHub Actions builds the Windows installer, Linux AppImage, and Debian package, then attaches all three to one GitHub Release. Pull requests and pushes to `main` run tests, typechecking, and desktop builds on both operating systems.

## Project Structure

| File/Directory | Description |
|----------------|-------------|
| `camio` | Main CLI command (bash) |
| `src/cli.ts` | Cross-platform Node/Electron CLI entrypoint |
| `src/desktop/main.ts` | Desktop app main process (Electron) |
| `src/desktop/preload.cts` | Electron preload script for IPC |
| `src/desktop/renderer/` | Camio Studio UI (HTML/CSS/JS) |
| `src/fx/camio-fx.c` | Native Linux Studio FX processor (`bin/camio-fx`) |
| `src/gui/server.ts` | Web GUI server (Bun) |
| `src/gui/index.html` | Web GUI interface |
| `src/App.tsx` | Terminal UI (Ink React) |
| `src/utils.ts` | Shared utilities (device/camera, FX, thermal, mDNS) |
| `src/qr-pair.ts` | QR code pairing with mDNS discovery |
| `patches/scrcpy-server-camera-ctrl.patch` | Custom scrcpy camera control socket patch |
| `setup.sh` | Install dependencies and build scrcpy |
| `uninstall.sh` | Remove installation and cleanup |

## State Files

Camio stores runtime state in `~/.local/state/camio/` on Linux and `%LOCALAPPDATA%\Camio\` on Windows:

| File | Purpose |
|------|---------|
| `pid` | Process ID of running stream |
| `config` | Current stream settings (resolution, fps, rotation, etc.) |
| `scrcpy.log` | scrcpy output for debugging |
| `fx.pid` / `fx.conf` / `fx.log` / `fx.stats` | Linux FX pipeline process, config, logs, and FPS/drop stats |
| `last-wireless.json` | Last connected wireless ADB endpoint |

## Troubleshooting

### "Camio" not showing in apps

On Windows, confirm the `Camio Camera` window is present, its OBS Window Capture source is visible, and OBS Virtual Camera is started. On Linux, check the V4L2 stream below.

1. Check stream is running:
   ```bash
   camio status
   ```

2. Ensure v4l2loopback is loaded:
   ```bash
   lsmod | grep v4l2loopback
   ```

3. If not loaded:
   ```bash
   sudo modprobe v4l2loopback card_label="Camio" exclusive_caps=1
   ```

4. Restart your video app after starting the stream

### Phone not detected

**USB:**
1. Enable USB debugging (Settings → Developer Options → USB debugging)
2. Check connection:
   ```bash
   camio devices
   ```
3. If "unauthorized", accept the prompt on your phone
4. Try a different USB cable (some cables are charge-only)
5. On Windows, install the phone manufacturer's ADB USB driver

**WiFi:**
1. Enable Wireless debugging (Settings → Developer Options → Wireless debugging)
2. Pair first time: `camio qr` or `camio pair <ip> <port> <code>`
3. Connect: `camio connect <ip> <port>`
4. Ensure phone and PC are on same network (same subnet)
5. Check if firewall is blocking adb ports (5555, 5037)

### scrcpy version too old

The camera feature requires scrcpy 2.0+. Run setup.sh to build from source:

```bash
./setup.sh
```

Or check your version:
```bash
scrcpy --version
# Must be 2.0 or higher
```

### Custom resolution not working

If a custom resolution fails (e.g., 4080x3060), it's likely a **hardware encoder limitation** on your phone.

**Solution**: Use standard resolutions:
- `1920x1080` (recommended - works on all devices)
- `1280x720` (lower bandwidth)
- `3840x2160` (4K - if your phone supports it)

Check logs for details:
```bash
cat ~/.local/state/camio/scrcpy.log
```

### Desktop app won't start

1. Ensure the app is built:
   ```bash
   pnpm run desktop:build
   ```

2. Check for Electron errors:
   ```bash
   pnpm run desktop:dev
   ```

3. Ensure Electron is properly installed:
   ```bash
   node node_modules/electron/install.js
   ```

### WSL2 Limitations

WSL2 uses a custom Microsoft kernel that **does not include v4l2loopback**. This means:

- **Virtual webcam will NOT work** - You cannot use your phone as a webcam in Windows apps (Zoom, Teams, etc.)
- **Camera viewing works** - You can still view your phone's camera feed in a window using `scrcpy --video-source=camera`

**Error you'll see:**
```
modprobe: FATAL: Module v4l2loopback not found in directory /lib/modules/5.15.167.4-microsoft-standard-WSL2
```

**Workarounds:**

1. **Use native Linux** - Dual-boot or use a Linux VM with proper kernel module support
2. **Screen share the scrcpy window** - Run camera in window mode and share that window in your video call
3. **Build custom WSL2 kernel** - Advanced: Compile WSL2 kernel with v4l2loopback support ([guide](https://github.com/microsoft/WSL/issues/6348))

For full virtual webcam functionality, a native Linux installation is recommended.

### Stream quality issues

- **Laggy/choppy**: Lower resolution or FPS (`--res 720p --fps 15`)
- **Blurry**: Use higher resolution (`--res 1080p` or `--res 4k`)
- **WiFi latency**: Connect via USB for best performance

## How It Works

```
┌─────────────┐     USB/WiFi      ┌─────────────┐
│   Android   │ ←───────────────→ │    Linux    │
│   Phone     │    adb + scrcpy   │     PC      │
│  (camera)   │                   │             │
└─────────────┘                   └──────┬──────┘
                                         │
                                         ▼
                              ┌─────────────────────┐
                              │ v4l2loopback (Linux)│
                              │ or OBS (Windows 11) │
                              │  (virtual webcam)   │
                              └──────────┬──────────┘
                                         │
                    ┌────────────────────┼────────────────────┐
                    ▼                    ▼                    ▼
              ┌──────────┐        ┌──────────┐        ┌──────────┐
              │   Zoom   │        │  Chrome  │        │   OBS    │
              └──────────┘        └──────────┘        └──────────┘
```

1. **scrcpy 2.x** captures video from Android camera over USB/WiFi (no app needed on phone)
2. **v4l2loopback** creates `Camio` on Linux; OBS Window Capture and OBS Virtual Camera provide Windows output
3. **camio** manages the stream and provides CLI/TUI/Desktop/Web interfaces

## Uninstall

### One-Line Uninstall

```bash
curl -fsSL https://raw.githubusercontent.com/arshsisodiya/camio/main/uninstall-remote.sh | bash
```

### Local Uninstall

If you have the source code:

```bash
./uninstall.sh
```

This removes:
- Symlink from `~/.local/bin/camio`
- State files from `~/.local/state/camio/`
- Node modules
- Build artifacts (keeps source code)

To completely remove, also delete the project directory and uninstall scrcpy if desired.

## Contributing

Contributions are welcome! Please:
1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Submit a pull request

## License

MIT

---

**Made for Pop!_OS / Ubuntu Linux** | Uses [scrcpy](https://github.com/Genymobile/scrcpy) under the hood
