#!/bin/bash
set -e

INSTALL_DIR="$HOME/.local/camio"
REPO_URL="https://github.com/arshsisodiya/camio.git"

echo "=== Camio Installer ==="
echo ""

# Check if git is installed
if ! command -v git &> /dev/null; then
    echo "Error: git is not installed. Please install git first:"
    if [ -f /etc/arch-release ]; then
        echo "  sudo pacman -S git"
    else
        echo "  sudo apt install git"
    fi
    exit 1
fi

# Check if already installed
if [ -d "$INSTALL_DIR" ]; then
    echo "Camio is already installed at $INSTALL_DIR"
    echo ""
    read -p "Do you want to update it? (y/N) " -n 1 -r
    echo ""
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        echo ">>> Updating Camio..."
        cd "$INSTALL_DIR"
        git pull
        ./setup.sh
        exit 0
    else
        echo "Installation cancelled."
        exit 0
    fi
fi

# Create parent directory if needed
mkdir -p "$HOME/.local"

# Clone the repository
echo ">>> Cloning Camio to $INSTALL_DIR..."
git clone "$REPO_URL" "$INSTALL_DIR"

# Run setup
echo ""
echo ">>> Running setup..."
cd "$INSTALL_DIR"
./setup.sh

echo ""
echo "=== Installation Complete! ==="
echo ""
echo "Camio is installed at: $INSTALL_DIR"
echo ""
echo "Run 'camio' to get started!"
