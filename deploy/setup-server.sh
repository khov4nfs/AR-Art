#!/usr/bin/env bash
# Existing EVERIE production VPS: one entrypoint for prerequisites and deployment.
set -Eeuo pipefail
umask 077
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
die() { printf '[everie] ERROR: %s\n' "$*" >&2; exit 1; }
log() { printf '[everie] %s\n' "$*"; }
case "${1:-}" in
  --help|-h) echo "Usage: sudo bash deploy/setup-server.sh [--check]"; exit 0;;
  ""|--check) ;;
  *) die "Unknown option: $1";;
esac
[[ $# -le 1 ]] || die "Expected at most one option."
[[ $EUID -eq 0 ]] || die "Run with sudo on the production VPS."
[[ "$(uname -s)" == Linux ]] || die "A Linux production host is required."
ENV_FILE="${EVERIE_ENV_FILE:-$ROOT/deploy/.env}"
[[ -f "$ENV_FILE" ]] || die "Missing existing production env. Set EVERIE_ENV_FILE to its absolute path; do not generate a new SESSION_SECRET."
[[ "$(stat -c %a "$ENV_FILE")" == 600 ]] || die "Existing production env must have mode 600."
export EVERIE_ENV_FILE="$(realpath "$ENV_FILE")"
export SITE_URL=https://everievn.com
export COOKIE_SECURE=true
# Do not let an inherited demo signing key override the authoritative env file.
unset SESSION_SECRET
export DEBIAN_FRONTEND=noninteractive
apt_ready=false
apt_install() {
  command -v apt-get >/dev/null || die "Missing prerequisites; automatic package installation supports Debian/Ubuntu only."
  if [[ "$apt_ready" == false ]]; then apt-get update; apt_ready=true; fi
  apt-get install -y --no-remove --no-install-recommends "$@"
}
missing=()
for spec in curl:curl python3:python3 tar:tar sha256sum:coreutils flock:util-linux xz:xz-utils; do
  cmd="${spec%%:*}"; pkg="${spec#*:}"
  command -v "$cmd" >/dev/null || missing+=("$pkg")
done
if [[ ! -s /etc/ssl/certs/ca-certificates.crt ]]; then missing+=(ca-certificates); fi
if (( ${#missing[@]} )); then apt_install "${missing[@]}"; fi
# Serialize this entrypoint; never stop unrelated containers or prune volumes.
exec 9>/run/lock/everie-production-deploy.lock
flock -n 9 || die "Another EVERIE setup is running."
if ! command -v docker >/dev/null; then
  log "Installing Docker Engine from the host's trusted apt repositories"
  apt_install docker.io
fi
if ! docker compose version >/dev/null 2>&1; then
  log "Installing Docker Compose v2 from configured apt repositories"
  command -v apt-get >/dev/null || die "Docker Compose v2 is missing."
  if [[ "$apt_ready" == false ]]; then apt-get update; apt_ready=true; fi
  compose_pkg=""
  for pkg in docker-compose-v2 docker-compose-plugin; do
    if apt-cache policy "$pkg" | grep -E 'Candidate: [0-9]' >/dev/null; then compose_pkg="$pkg"; break; fi
  done
  [[ -n "$compose_pkg" ]] || die "No Compose v2 package in configured apt sources. Configure the official Docker apt repository for this OS and rerun (existing Docker will not be replaced)."
  apt_install "$compose_pkg"
fi
if ! docker info >/dev/null 2>&1; then
  command -v systemctl >/dev/null || die "Docker daemon unavailable."
  systemctl start docker
fi
docker info >/dev/null || die "Docker daemon unavailable."
docker compose version
if ! docker buildx version >/dev/null 2>&1; then
  log "Installing Docker Buildx from configured apt repositories"
  command -v apt-get >/dev/null || die "Docker Buildx is missing."
  if [[ "$apt_ready" == false ]]; then apt-get update; apt_ready=true; fi
  buildx_pkg=""
  for pkg in docker-buildx docker-buildx-plugin; do
    if apt-cache policy "$pkg" | grep -E 'Candidate: [0-9]' >/dev/null; then buildx_pkg="$pkg"; break; fi
  done
  [[ -n "$buildx_pkg" ]] || die "No matching Buildx package available. Configure the official Docker apt repository for this OS."
  apt_install "$buildx_pkg"
fi
docker buildx version >/dev/null
# Only the preflight/maintenance inspection needs host Node. The app builds
# and runs in Docker. Never change a system Node installation.
temp=""
trap 'if [[ -n "$temp" ]]; then rm -rf -- "$temp"; fi' EXIT
if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)'; then
  case "$(uname -m)" in x86_64) arch=x64;; aarch64|arm64) arch=arm64;; *) die "Automatic Node setup supports x64 and arm64.";; esac
  version=24.22.3
  file="node-v$version-linux-$arch.tar.xz"
  url="https://nodejs.org/dist/v$version"
  temp="$(mktemp -d)"
  log "Preparing temporary Node $version for production preflight"
  curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' "$url/$file" -o "$temp/$file"
  curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' "$url/SHASUMS256.txt" -o "$temp/SHASUMS256.txt"
  (cd "$temp"; awk -v f="$file" '$2==f {print; found++} END {if(found!=1)exit 1}' SHASUMS256.txt > selected.sha256; sha256sum -c selected.sha256; tar -xJf "$file")
  export PATH="$temp/node-v$version-linux-$arch/bin:$PATH"
fi
node -e 'if(Number(process.versions.node.split(".")[0])<22)process.exit(1)'
log "Checking existing production volumes, credentials and reverse-proxy network for $SITE_URL"
bash deploy/production.sh check
if [[ "${1:-}" == --check ]]; then exit 0; fi
log "Building and deploying EVERIE; existing data will be backed up."
bash deploy/production.sh deploy
log "Ready: https://everievn.com (AR: https://everievn.com/ar)"
