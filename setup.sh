#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "=== Camio Setup ==="
echo ""

BUILD_SCRCPY=true

if [ -f /etc/arch-release ]; then
    BUILD_SCRCPY=false
    ARCH_PACKAGES=(
        alsa-lib android-tools bun curl ffmpeg git gtk3 libnotify libsecret
        libxss libxtst nodejs nss pnpm scrcpy unzip xdg-utils
        v4l2loopback-dkms v4l2loopback-utils
    )

    if [ ! -e "/usr/lib/modules/$(uname -r)/build" ]; then
        case "$(uname -r)" in
            *-arch*) ARCH_PACKAGES+=(linux-headers) ;;
            *-lts*) ARCH_PACKAGES+=(linux-lts-headers) ;;
            *-zen*) ARCH_PACKAGES+=(linux-zen-headers) ;;
            *-hardened*) ARCH_PACKAGES+=(linux-hardened-headers) ;;
            *)
                echo "ERROR: Cannot determine the headers package for kernel $(uname -r)."
                echo "Install its matching kernel headers, then run this script again."
                exit 1
                ;;
        esac
    fi

    echo ">>> Updating Arch Linux and installing dependencies..."
    sudo pacman -Syu --needed --noconfirm "${ARCH_PACKAGES[@]}"
elif command -v apt-get &> /dev/null; then
    echo ">>> Updating package lists..."
    sudo apt-get update

    echo ">>> Installing build dependencies and v4l2loopback..."
    sudo apt-get install -y \
        ffmpeg libsdl2-2.0-0 adb wget gcc git pkg-config meson ninja-build \
        libsdl2-dev libavcodec-dev libavdevice-dev libavformat-dev libavutil-dev \
        libswresample-dev libusb-1.0-0 libusb-1.0-0-dev \
        v4l2loopback-dkms v4l2loopback-utils \
        curl unzip
else
    echo "ERROR: Unsupported Linux distribution."
    echo "This setup script supports Arch Linux, Debian, Ubuntu, and Pop!_OS."
    exit 1
fi

echo ">>> Installing Bun..."
if ! command -v bun &> /dev/null; then
    curl -fsSL https://bun.sh/install | bash
    export BUN_INSTALL="$HOME/.bun"
    export PATH="$BUN_INSTALL/bin:$PATH"
fi

echo ">>> Installing pnpm..."
if ! command -v pnpm &> /dev/null; then
    curl -fsSL https://get.pnpm.io/install.sh | sh -
    export PNPM_HOME="$HOME/.local/share/pnpm"
    export PATH="$PNPM_HOME:$PATH"
fi

echo ">>> Installing Node.js dependencies..."
pnpm install

echo ">>> Setting up Electron..."
node node_modules/electron/install.js
pnpm exec electron --version

echo ">>> Building desktop app..."
pnpm run desktop:build

if [ "$BUILD_SCRCPY" = true ]; then
    echo ">>> Setting up build directory..."
    SCRCPY_VERSION="v4.1"
    SCRCPY_SERVER_SHA256="deacb991ed2509715160ffdc7907e47b4160eb30d1566217e9047fd5b8850cae"
    mkdir -p build_scrcpy
    cd build_scrcpy

    if [ ! -d "scrcpy" ]; then
        echo ">>> Cloning scrcpy..."
        git clone https://github.com/Genymobile/scrcpy
        cd scrcpy
    else
        cd scrcpy
        git fetch --tags
    fi

    echo ">>> Checking out scrcpy $SCRCPY_VERSION"
    git checkout "$SCRCPY_VERSION"

    echo ">>> Downloading prebuilt server..."
    wget -O scrcpy-server "https://github.com/Genymobile/scrcpy/releases/download/${SCRCPY_VERSION}/scrcpy-server-${SCRCPY_VERSION}"
    echo "$SCRCPY_SERVER_SHA256  scrcpy-server" | sha256sum --check --status || {
        echo "ERROR: scrcpy server checksum verification failed"
        exit 1
    }

    echo ">>> Building scrcpy client..."
    meson setup x --buildtype=release --strip -Db_lto=true -Dprebuilt_server=scrcpy-server --wipe 2>/dev/null || \
        meson setup x --buildtype=release --strip -Db_lto=true -Dprebuilt_server=scrcpy-server
    ninja -C x

    echo ">>> Installing scrcpy..."
    sudo ninja -C x install

    cd "$SCRIPT_DIR"
fi

echo ">>> Installing camio command..."
mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"
rm -f "$HOME/.local/bin/popdroidcam" "$HOME/.local/bin/popdroidcam-desktop"
rm -f "$HOME/.local/share/applications/popdroidcam.desktop"
rm -f "$HOME/.local/share/icons/hicolor/256x256/apps/popdroidcam.png" "$HOME/.local/share/icons/hicolor/512x512/apps/popdroidcam.png"
ln -sf "$SCRIPT_DIR/camio" "$HOME/.local/bin/camio"

cat > "$HOME/.local/bin/camio-desktop" << EOF
#!/bin/bash
set -e

APP_DIR="$SCRIPT_DIR"
export BUN_INSTALL="\$HOME/.bun"
export PNPM_HOME="\$HOME/.local/share/pnpm"
export PATH="/usr/local/bin:\$HOME/.local/bin:\$BUN_INSTALL/bin:\$PNPM_HOME/bin:\$PNPM_HOME:\$PATH"

cd "\$APP_DIR"
if [ ! -f "dist/desktop/main.js" ]; then
    pnpm run desktop:build
fi

exec "\$APP_DIR/node_modules/.bin/electron" "\$APP_DIR/dist/desktop/main.js" "\$@"
EOF
chmod +x "$HOME/.local/bin/camio-desktop"

if [ -f "$SCRIPT_DIR/icon.png" ]; then
    echo ">>> Installing app icon..."
    mkdir -p "$HOME/.local/share/icons/hicolor/256x256/apps" "$HOME/.local/share/icons/hicolor/512x512/apps"
    rm -f "$HOME/.local/share/icons/hicolor/scalable/apps/camio.svg"
    cp "$SCRIPT_DIR/icon.png" "$HOME/.local/share/icons/hicolor/256x256/apps/camio.png"
    cp "$SCRIPT_DIR/icon.png" "$HOME/.local/share/icons/hicolor/512x512/apps/camio.png"
    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
        gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
    fi
fi

cat > "$HOME/.local/share/applications/camio.desktop" << EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=Camio
GenericName=Android Webcam
Comment=Turn your Android phone into a high-quality webcam
Exec=$HOME/.local/bin/camio-desktop
Icon=camio
Terminal=false
Categories=AudioVideo;Video;
Keywords=webcam;camera;android;phone;scrcpy;
StartupNotify=true
StartupWMClass=Camio
EOF
chmod +x "$HOME/.local/share/applications/camio.desktop"
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
fi

if [[ ":$PATH:" != *":$HOME/.local/bin:"* ]]; then
    echo ""
    echo ">>> Adding ~/.local/bin to PATH..."
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.zshrc" 2>/dev/null || true
    echo ""
    echo "Run 'source ~/.bashrc' or restart your terminal to use 'camio' command."
fi

echo ">>> Configuring and loading v4l2loopback module..."
sudo rm -f /etc/modprobe.d/popdroidcam.conf /etc/modules-load.d/popdroidcam.conf
printf 'options v4l2loopback devices=3 video_nr=0,2,1 card_label="Camio,Camio-2,Camio-Raw" exclusive_caps=1,1,1\n' | sudo tee /etc/modprobe.d/camio.conf >/dev/null
printf 'v4l2loopback\n' | sudo tee /etc/modules-load.d/camio.conf >/dev/null
sudo modprobe -r v4l2loopback 2>/dev/null || true
if ! sudo modprobe v4l2loopback; then
    echo "WARNING: v4l2loopback could not be loaded."
    echo "If the kernel was just updated, reboot and run this setup again."
fi

echo ">>> Verifying installation..."
scrcpy --version
bun --version

echo ""
echo "=== Setup Complete! ==="
echo ""
echo "Usage:"
echo "  camio          - Launch interactive TUI"
echo "  camio desktop  - Launch desktop GUI app"
echo "  camio start    - Start camera in background"
echo "  camio stop     - Stop camera"
echo "  camio status   - Check status"
echo "  camio help     - Show all commands"
echo ""
echo "If 'camio' command not found, run: source ~/.bashrc"
