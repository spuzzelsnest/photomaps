#!/usr/bin/env bash
# Installs photomaps on macOS or Linux, and starts it.
#
#   ./install.sh              install what is missing, start photomaps, open it in the browser
#   ./install.sh --yes        the same, answering yes to every question
#   ./install.sh --uninstall  stop it and remove the automatic start (your photos and data/ stay)
#
# What it does, asking first before anything that changes your system:
#   1. Node.js 22.13 or newer: uses the one you have, or installs it (Homebrew on a Mac, otherwise
#      the official build from nodejs.org into runtime/ in this folder, checked against its checksum)
#   2. exiftool and ffmpeg, with your package manager (brew, apt, dnf, pacman or zypper)
#   3. .env with the default settings (folders are chosen in the app)
#   4. starts photomaps when you log in (launchd on a Mac, a systemd user service on Linux)
set -euo pipefail

APP="$(cd "$(dirname "$0")" && pwd)"
NAME="photomap"
LABEL="com.github.spuzzelsnest.photomap"
YES=0
UNINSTALL=0
for arg in "$@"; do
	case "$arg" in
		-y|--yes) YES=1 ;;
		--uninstall) UNINSTALL=1 ;;
		-h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
		*) echo "Unknown option: $arg (try --help)" >&2; exit 1 ;;
	esac
done

OS="$(uname -s)"
case "$OS" in
	Darwin) PLATFORM=mac ;;
	Linux) PLATFORM=linux ;;
	*) echo "This script is for macOS and Linux. On Windows, run install.cmd." >&2; exit 1 ;;
esac

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
ask() {
	# ask "Question?" -> 0 for yes. Default yes; --yes answers yes; no terminal means no.
	[ "$YES" = 1 ] && return 0
	[ -t 0 ] || return 1
	local answer
	read -r -p "  $1 [Y/n] " answer
	[[ -z "$answer" || "$answer" =~ ^[Yy] ]]
}

export PATH="$APP/runtime/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# ---- uninstall ----
if [ "$UNINSTALL" = 1 ]; then
	say "Removing the automatic start"
	if [ "$PLATFORM" = mac ]; then
		plist="$HOME/Library/LaunchAgents/$LABEL.plist"
		launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
		rm -f "$plist"
	else
		systemctl --user disable --now "$NAME.service" 2>/dev/null || true
		rm -f "$HOME/.config/systemd/user/$NAME.service"
		systemctl --user daemon-reload 2>/dev/null || true
	fi
	ok "Stopped. Your photos, settings (.env) and data/ are still here; delete this folder to remove everything."
	exit 0
fi

# ---- package manager ----
PM=""
if [ "$PLATFORM" = mac ]; then
	command -v brew >/dev/null && PM=brew
else
	for candidate in apt-get dnf pacman zypper; do
		if command -v "$candidate" >/dev/null; then PM="$candidate"; break; fi
	done
fi
SUDO=""
if [ "$PM" != brew ] && [ "$(id -u)" != 0 ]; then SUDO="sudo"; fi

APT_UPDATED=0
pm_install() {
	# pm_install <apt name> <dnf name> <pacman name> <zypper name> <brew name>
	case "$PM" in
		brew) brew install "$5" ;;
		apt-get)
			if [ "$APT_UPDATED" = 0 ]; then $SUDO apt-get update -q; APT_UPDATED=1; fi
			$SUDO apt-get install -y -q "$1" ;;
		dnf) $SUDO dnf install -y "$2" ;;
		pacman) $SUDO pacman -S --needed --noconfirm "$3" ;;
		zypper) $SUDO zypper --non-interactive install "$4" ;;
		*) return 1 ;;
	esac
}

# ---- 1. Node.js ----
say "1/4 Node.js"
node_ok() {
	command -v node >/dev/null || return 1
	node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'
}

install_node_runtime() {
	# The official Node.js 24 build from nodejs.org, into runtime/node, checked against SHASUMS256.txt.
	local arch
	case "$(uname -m)" in
		x86_64|amd64) arch=x64 ;;
		arm64|aarch64) arch=arm64 ;;
		*) echo "No Node.js build for $(uname -m); install Node.js 22.13 or newer yourself." >&2; exit 1 ;;
	esac
	local os="linux" ext="tar.xz"
	[ "$PLATFORM" = mac ] && { os="darwin"; ext="tar.gz"; }
	local base="https://nodejs.org/dist/latest-v24.x"
	local tmp
	tmp="$(mktemp -d)"
	curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
	local file
	file="$(grep -o "node-v[0-9.]*-$os-$arch\.$ext" "$tmp/SHASUMS256.txt" | head -n 1)"
	[ -n "$file" ] || { echo "Could not find a Node.js download for $os-$arch." >&2; exit 1; }
	echo "  Downloading $file"
	curl -fSL --progress-bar "$base/$file" -o "$tmp/$file"
	local want got
	want="$(grep " $file\$" "$tmp/SHASUMS256.txt" | cut -d' ' -f1)"
	if command -v sha256sum >/dev/null; then got="$(sha256sum "$tmp/$file" | cut -d' ' -f1)"; else got="$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1)"; fi
	[ "$want" = "$got" ] || { echo "The download does not match its checksum; stopped." >&2; rm -rf "$tmp"; exit 1; }
	rm -rf "$APP/runtime/node"
	mkdir -p "$APP/runtime/node"
	tar -xf "$tmp/$file" -C "$APP/runtime/node" --strip-components 1
	rm -rf "$tmp"
}

# Homebrew's node@22, node@24, ... are not on PATH by themselves: use the newest one that is new enough.
if ! node_ok; then
	for dir in $(ls -d /opt/homebrew/opt/node@*/bin /usr/local/opt/node@*/bin 2>/dev/null | sort -t@ -k2 -n -r); do
		PATH="$dir:$PATH"
		node_ok && break
		PATH="${PATH#"$dir:"}"
	done
fi

if node_ok; then
	ok "Node.js $(node --version) ($(command -v node))"
elif [ "$PM" = brew ] && ask "Install Node.js with Homebrew?"; then
	brew install node
	node_ok || { echo "Node.js is still too old; run: brew upgrade node" >&2; exit 1; }
	ok "Node.js $(node --version)"
elif ask "Download Node.js 24 from nodejs.org into $APP/runtime (no admin rights needed)?"; then
	install_node_runtime
	node_ok || { echo "Node.js did not install." >&2; exit 1; }
	ok "Node.js $(node --version) in runtime/"
else
	echo "photomaps needs Node.js 22.13 or newer: https://nodejs.org" >&2
	exit 1
fi
NODE="$(command -v node)"

# ---- 2. exiftool and ffmpeg ----
say "2/4 exiftool and ffmpeg"
missing=()
command -v exiftool >/dev/null || missing+=(exiftool)
command -v ffmpeg >/dev/null || missing+=(ffmpeg)
if [ ${#missing[@]} -eq 0 ]; then
	ok "exiftool and ffmpeg found"
elif [ -z "$PM" ]; then
	warn "Missing: ${missing[*]}. Install them with your package manager, then run this script again."
	[ "$PLATFORM" = mac ] && warn "On a Mac, install Homebrew first: https://brew.sh"
	exit 1
elif ask "Install ${missing[*]} with $PM${SUDO:+ (asks for your password)}?"; then
	for tool in "${missing[@]}"; do
		case "$tool" in
			exiftool) pm_install libimage-exiftool-perl perl-Image-ExifTool perl-image-exiftool exiftool exiftool ;;
			ffmpeg)
				# Fedora ships ffmpeg-free; the full ffmpeg needs RPM Fusion.
				if [ "$PM" = dnf ]; then $SUDO dnf install -y ffmpeg || $SUDO dnf install -y ffmpeg-free
				else pm_install ffmpeg ffmpeg ffmpeg ffmpeg ffmpeg; fi ;;
		esac
	done
	command -v exiftool >/dev/null || { echo "exiftool did not install." >&2; exit 1; }
	command -v ffmpeg >/dev/null || warn "ffmpeg did not install: videos are left out, and on Linux also photos."
	ok "exiftool and ffmpeg installed"
else
	echo "photomaps needs exiftool (and ffmpeg for videos). Install them and run this script again." >&2
	exit 1
fi

# ---- 3. settings ----
say "3/4 Settings"
if [ -f "$APP/.env" ]; then
	ok ".env is there (change it on the settings screen)"
else
	umask 077
	cat > "$APP/.env" <<'EOF'
# photomaps settings. The folders are chosen on the settings screen; see .env.example for all options.
HOST=127.0.0.1
PORT=8450
VIDEO_COPIES=1
EOF
	umask 022
	ok "Made .env (this computer only, port 8450)"
fi
PORT="$(grep -E '^[[:space:]]*PORT[[:space:]]*=' "$APP/.env" | tail -n 1 | cut -d= -f2 | tr -d ' "'"'" || true)"
PORT="${PORT:-8450}"
SCHEME=http
[ -f "$APP/cert/https.key" ] && SCHEME=https
URL="$SCHEME://localhost:$PORT/"

# ---- 4. start ----
say "4/4 Start"
started=0
if [ "$PLATFORM" = mac ]; then
	if ask "Start photomaps now, and every time you log in?"; then
		plist="$HOME/Library/LaunchAgents/$LABEL.plist"
		mkdir -p "$HOME/Library/LaunchAgents" "$APP/data"
		# Paths are escaped for the XML file.
		x() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
		cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>$(x "$NODE")</string>
		<string>$(x "$APP/server.js")</string>
	</array>
	<key>WorkingDirectory</key><string>$(x "$APP")</string>
	<key>EnvironmentVariables</key>
	<dict><key>PATH</key><string>$(x "$PATH")</string></dict>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
	<key>ThrottleInterval</key><integer>10</integer>
	<key>StandardOutPath</key><string>$(x "$APP/data/server.log")</string>
	<key>StandardErrorPath</key><string>$(x "$APP/data/server.log")</string>
</dict>
</plist>
EOF
		launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
		launchctl bootstrap "gui/$(id -u)" "$plist"
		started=1
		ok "Runs in the background and starts when you log in (log: data/server.log)"
		echo "  Restart: launchctl kickstart -k gui/$(id -u)/$LABEL    Stop for good: ./install.sh --uninstall"
	fi
elif command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
	if ask "Start photomaps now, and every time you log in?"; then
		unit="$HOME/.config/systemd/user/$NAME.service"
		mkdir -p "$(dirname "$unit")"
		cat > "$unit" <<EOF
[Unit]
Description=photomaps
After=network-online.target

[Service]
WorkingDirectory=$APP
ExecStart="$NODE" "$APP/server.js"
Environment="PATH=$PATH"
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
EOF
		systemctl --user daemon-reload
		systemctl --user enable --now "$NAME.service"
		systemctl --user restart "$NAME.service"
		started=1
		ok "Runs in the background and starts when you log in (log: journalctl --user -u $NAME)"
		echo "  Restart: systemctl --user restart $NAME    Stop for good: ./install.sh --uninstall"
		echo "  To keep it running when you are logged out: sudo loginctl enable-linger $USER"
	fi
fi

if [ "$started" = 0 ]; then
	echo "  Start it yourself whenever you want it:  $APP/start.sh"
	exit 0
fi

# Wait until it answers, then open it.
for _ in $(seq 1 30); do
	if curl -fsk -o /dev/null "$URL"; then break; fi
	sleep 0.5
done
if curl -fsk -o /dev/null "$URL"; then
	say "photomaps is running: $URL"
	if [ "$PLATFORM" = mac ]; then open "$URL"; elif command -v xdg-open >/dev/null; then xdg-open "$URL" >/dev/null 2>&1 || true; fi
else
	warn "photomaps did not answer on $URL yet. Look in the log for the reason."
	exit 1
fi
