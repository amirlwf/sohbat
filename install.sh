#!/usr/bin/env bash
# SohBat one-command server install.
#
#   curl -fsSL https://raw.githubusercontent.com/amirlwf/sohbat/main/install.sh \
#     | sudo bash -s -- --domain voice.example.com
#   curl -fsSL https://raw.githubusercontent.com/amirlwf/sohbat/main/install.sh \
#     | sudo bash -s -- --ip 203.0.113.10
#
# Domain mode: Caddy gets a Let's Encrypt certificate (ports 80/443).
# IP mode: panel on http://IP:8080 (browsers block mic on plain HTTP;
# desktop/Android apps work, domain mode is recommended for web voice).
set -euo pipefail

DOMAIN=""
IP=""
INSTALL_DIR="${SOHBAT_DIR:-/opt/sohbat}"
BRANCH="${SOHBAT_BRANCH:-main}"
SOURCE_DIR=""
UPDATE=0

usage() {
  cat <<'EOF'
Usage: install.sh (--domain <host> | --ip <address>) [options]
  --domain <host>   Public domain pointing at this server (HTTPS via Caddy)
  --ip <address>    Public IP; panel on http://IP:8080
  --dir <path>      Install directory (default /opt/sohbat)
  --branch <name>   Git branch to download (default main)
  --source-dir <p>  Install from a local checkout instead of downloading
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a value}"; shift 2 ;;
    --ip) IP="${2:?--ip needs a value}"; shift 2 ;;
    --dir) INSTALL_DIR="${2:?--dir needs a value}"; shift 2 ;;
    --branch) BRANCH="${2:?--branch needs a value}"; shift 2 ;;
    --source-dir) SOURCE_DIR="${2:?--source-dir needs a value}"; shift 2 ;;
    --update) UPDATE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install.sh: unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

[ "$(uname -s)" = "Linux" ] || { echo "SohBat server install supports Linux only." >&2; exit 1; }
if [ "$(id -u)" != 0 ] && [ -z "${SOHBAT_ALLOW_NONROOT:-}" ]; then
  echo "Run as root, e.g.: curl -fsSL .../install.sh | sudo bash -s -- --domain voice.example.com" >&2
  exit 1
fi
if [ -n "$DOMAIN" ] && [ -n "$IP" ]; then
  echo "Use either --domain or --ip, not both." >&2; exit 1
fi
if [ -z "$DOMAIN" ] && [ -z "$IP" ]; then
  IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
  [ -n "$IP" ] || { echo "Pass --domain <host> or --ip <address>." >&2; exit 1; }
  echo "No domain/IP given; using detected IP $IP (panel http://$IP:8080)"
fi
if [ -n "$DOMAIN" ]; then
  case "$DOMAIN" in
    *[!A-Za-z0-9.-]*|.*|*..*|*-) echo "Invalid domain: $DOMAIN" >&2; exit 1 ;;
  esac
fi

# --- Docker ---------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker..."
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL https://get.docker.com | sh
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- https://get.docker.com | sh
  else
    echo "curl or wget is required to install Docker." >&2; exit 1
  fi
fi
if command -v systemctl >/dev/null 2>&1; then
  systemctl enable --now docker >/dev/null 2>&1 || true
fi
docker info >/dev/null 2>&1 || { echo "Docker daemon is not running." >&2; exit 1; }
if ! docker compose version >/dev/null 2>&1 && ! command -v docker-compose >/dev/null 2>&1; then
  echo "Docker Compose plugin is missing; install docker-compose-plugin and re-run." >&2
  exit 1
fi
compose() {
  if docker compose version >/dev/null 2>&1; then
    docker compose --env-file "$INSTALL_DIR/.env" -f "$INSTALL_DIR/docker-compose.yml" "$@"
  else
    docker-compose --env-file "$INSTALL_DIR/.env" -f "$INSTALL_DIR/docker-compose.yml" "$@"
  fi
}

# --- Source ---------------------------------------------------------------
mkdir -p "$INSTALL_DIR/data" "$INSTALL_DIR/logs" "$INSTALL_DIR/backups"
# API container runs as node (uid 1000); bind-mounted dirs must be writable.
chown -R 1000:1000 "$INSTALL_DIR/data" "$INSTALL_DIR/logs"
tmp_src="$(mktemp -d)"
trap 'rm -rf "$tmp_src"' EXIT
if [ -n "$SOURCE_DIR" ]; then
  tar -cf - -C "$SOURCE_DIR" \
    --exclude='./.git' --exclude='./.tools' --exclude='node_modules' \
    --exclude='./apps/web/dist' --exclude='./apps/api/dist' \
    --exclude='./apps/desktop/release' --exclude='./apps/android/dist' \
    --exclude='./apps/android/android/app/build' . | tar -xf - -C "$tmp_src"
else
  echo "Downloading SohBat ($BRANCH)..."
  url="https://codeload.github.com/amirlwf/sohbat/tar.gz/refs/heads/$BRANCH"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" | tar -xz -C "$tmp_src" --strip-components=1
  else
    wget -qO- "$url" | tar -xz -C "$tmp_src" --strip-components=1
  fi
fi
rm -rf "$INSTALL_DIR/src"
mkdir -p "$INSTALL_DIR/src"
cp -a "$tmp_src/." "$INSTALL_DIR/src/"
cp "$INSTALL_DIR/src/server/docker-compose.yml" "$INSTALL_DIR/docker-compose.yml"

# --- Secrets and config (preserved across reinstall/update) ---------------
env_file="$INSTALL_DIR/.env"
get_env() {
  [ -f "$env_file" ] || return 0
  grep -E "^$1=" "$env_file" | tail -n 1 | cut -d= -f2- || true
}
random_hex() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 24;
  else head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; echo; fi
}
LIVEKIT_API_KEY="$(get_env LIVEKIT_API_KEY)"
LIVEKIT_API_SECRET="$(get_env LIVEKIT_API_SECRET)"
[ -n "$LIVEKIT_API_KEY" ] || LIVEKIT_API_KEY="sohbat-$(random_hex | cut -c1-12)"
[ -n "$LIVEKIT_API_SECRET" ] || LIVEKIT_API_SECRET="$(random_hex)"

if [ -n "$DOMAIN" ]; then
  PANEL_URL="https://$DOMAIN"
  LIVEKIT_URL="wss://$DOMAIN/livekit"
  cat > "$INSTALL_DIR/Caddyfile" <<EOF
$DOMAIN {
	handle_path /livekit/* {
		reverse_proxy livekit:7880
	}
	handle {
		reverse_proxy sohbat:8787
	}
}
EOF
else
  PANEL_URL="http://$IP:8080"
  LIVEKIT_URL="ws://$IP:8080/livekit"
  cat > "$INSTALL_DIR/Caddyfile" <<'EOF'
:8080 {
	handle_path /livekit/* {
		reverse_proxy livekit:7880
	}
	handle {
		reverse_proxy sohbat:8787
	}
}
EOF
fi

umask 077
cat > "$env_file" <<EOF
SOHBAT_DOMAIN=$DOMAIN
SOHBAT_IP=$IP
PANEL_URL=$PANEL_URL
LIVEKIT_URL=$LIVEKIT_URL
LIVEKIT_API_KEY=$LIVEKIT_API_KEY
LIVEKIT_API_SECRET=$LIVEKIT_API_SECRET
LOG_LEVEL=info
EOF
chmod 600 "$env_file"

sed -e "s/__LIVEKIT_API_KEY__/$LIVEKIT_API_KEY/" \
    -e "s/__LIVEKIT_API_SECRET__/$LIVEKIT_API_SECRET/" \
    "$INSTALL_DIR/src/server/livekit.yaml" > "$INSTALL_DIR/livekit.yaml"
chmod 600 "$INSTALL_DIR/livekit.yaml"

# --- CLI ------------------------------------------------------------------
install -m 0755 "$INSTALL_DIR/src/server/sohbat" /usr/local/bin/sohbat 2>/dev/null \
  || { cp "$INSTALL_DIR/src/server/sohbat" /usr/local/bin/sohbat; chmod 755 /usr/local/bin/sohbat; }

# --- Start ----------------------------------------------------------------
echo "Building and starting SohBat (first build can take a few minutes)..."
compose up -d --build
# Caddyfile is bind-mounted; recreate so IP/domain switches take effect.
compose up -d --force-recreate caddy

echo
echo "SohBat is up."
echo "  Panel:        $PANEL_URL"
echo "  Server addr:  $PANEL_URL   (enter this in desktop/Android apps)"
echo "  First account registered becomes admin."
echo "  CLI:          sohbat status | logs | restart | backup | doctor | url"
if [ -n "$DOMAIN" ]; then
  echo "  Open ports:   80/tcp, 443/tcp, 7881/tcp, 50000-50100/udp"
else
  echo "  Open ports:   8080/tcp, 7881/tcp, 50000-50100/udp"
  echo "  Note: web microphone needs HTTPS - use --domain for browser voice."
fi
