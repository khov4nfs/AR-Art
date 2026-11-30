#!/usr/bin/env bash
# Single-host local/demo startup. Production VPS uses deploy/production.sh.
set -Eeuo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
die() { printf '[setup] ERROR: %s\n' "$*" >&2; exit 1; }
log() { printf '\n[setup] %s\n' "$*"; }
trap 'printf "[setup] Failed at line %s; server not started.\n" "$LINENO" >&2' ERR

build_only=false
case "${1:-}" in
  "") ;;
  --build-only) build_only=true ;;
  --help|-h)
    printf '%s\n' 'Usage: COOKIE_SECURE=true HOSTNAME=127.0.0.1 PORT=3005 bash scripts/setup-and-start.sh [--build-only]'
    exit 0 ;;
  *) die "Unknown option: $1" ;;
esac
[[ $# -le 1 ]] || die "Expected at most one option."
command -v node >/dev/null || die "Node.js 22+ is required."
command -v npm >/dev/null || die "npm is required."
node -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1)' || die "Node.js 22+ is required."
[[ -f package-lock.json ]] || die "Missing package-lock.json."

# HOSTNAME is often inherited from the OS. Use loopback when no explicit bind
# address was provided. AR_BIND_HOST can override even the machine hostname.
bind_host="${AR_BIND_HOST:-$(printenv HOSTNAME || true)}"
if [[ -z "$bind_host" || ( -z "${AR_BIND_HOST:-}" && "$bind_host" == "$(hostname)" ) ]]; then
  bind_host=127.0.0.1
fi
export HOSTNAME="$bind_host"
export PORT="${PORT:-3005}"
export COOKIE_SECURE="${COOKIE_SECURE:-true}"
case "$COOKIE_SECURE" in true|false) ;; *) die "COOKIE_SECURE must be true or false." ;; esac
node -e 'const p=process.env.PORT; if (!/^[0-9]+$/.test(p)||Number(p)<1||Number(p)>65535) process.exit(1)' || die "PORT must be 1–65535."

if [[ "$build_only" == false ]]; then
  # Detect occupied ports before touching dependencies/build output.
  node --input-type=module -e '
    import net from "node:net";
    const server = net.createServer();
    server.once("error", error => { console.error("[setup] Cannot bind:", error.message); process.exitCode=1; });
    server.listen({host:process.env.HOSTNAME,port:Number(process.env.PORT)},()=>server.close());
  ' || die "Cannot bind $HOSTNAME:$PORT; stop the existing service yourself before retrying."
fi

log "Preparing writable local data and media directories"
mkdir -p data public/uploads/ar
[[ -w data && -w public/uploads && -w public/uploads/ar ]] || die "Data or uploads directory is not writable."
# Never source or overwrite .env files, databases, existing session secrets or uploads.
# Next.js loads its existing .env files through its normal production lifecycle.

# npm 11.17+/12 may forward a persistent allow-scripts setting as an
# environment/CLI policy when this script is launched through npm run.
# Project-scoped npm ci rejects that policy even with --ignore-scripts.
# Remove only these inherited variables in this process, leaving all
# .npmrc files, registries, credentials and install-script protections intact.
unset npm_config_allow_scripts NPM_CONFIG_ALLOW_SCRIPTS
log "Installing locked dependencies (including build dependencies)"
npm ci --include=dev --ignore-scripts --no-audit --no-fund
log "Running explicit postinstall (FFmpeg, model assets)"
npm run postinstall

# The existing postinstall treats FFmpeg download failures as nonfatal.
# For this all-in-one command, confirm the tools are actually usable.
resolve_tool() {
  local name="$1" configured="$2" candidate
  if [[ -n "$configured" ]]; then
    "$configured" -version >/dev/null 2>&1 || die "Configured $name is not executable: $configured"
    printf '%s\n' "$configured"
    return
  fi
  for candidate in "$PWD/bin/$name" "$PWD/tools/$name" "/srv/apps/ar-art-tools/$name" "/usr/local/bin/$name" "/usr/bin/$name" "$name"; do
    if "$candidate" -version >/dev/null 2>&1; then
      command -v "$candidate"
      return
    fi
  done
  die "$name unavailable. Install the trusted OS ffmpeg package or set its AR_ART_*_PATH."
}
export AR_ART_FFMPEG_PATH="$(resolve_tool ffmpeg "${AR_ART_FFMPEG_PATH:-}")"
[[ -n "$AR_ART_FFMPEG_PATH" ]] || die "FFmpeg unavailable."
export AR_ART_FFPROBE_PATH="$(resolve_tool ffprobe "${AR_ART_FFPROBE_PATH:-}")"
[[ -n "$AR_ART_FFPROBE_PATH" ]] || die "FFprobe unavailable."
encoders="$("$AR_ART_FFMPEG_PATH" -hide_banner -encoders 2>&1)"
[[ "$encoders" =~ [[:space:]]libx264[[:space:]] ]] || die "FFmpeg lacks the libx264 encoder required by AR video conversion."
log "FFmpeg and FFprobe verified"

# Prepare old published masks once on the host before opening the scanner.
# No Chromium installation on empty/new registries or --build-only.
if [[ "$build_only" == false ]]; then
  if missing="$(node scripts/backfill-ar-foreground.mjs --check)"; then
    if [[ "$missing" =~ ^[0-9]+$ && "$missing" != "0" ]]; then
      log "Preparing $missing legacy foreground reference(s) on the host"
      if npx --no-install playwright install chromium && npm run ar:foreground; then
        log "Legacy foreground references prepared"
      else
        printf '[setup] Legacy foreground preparation incomplete; existing scanner fallback is available.\n' >&2
      fi
    fi
  else
    printf '[setup] Could not inspect legacy references; no files changed.\n' >&2
  fi
fi

log "Building production application (including verified AR model assets)"
NODE_ENV=production npm run build
if [[ "$build_only" == true ]]; then
  log "Build complete (--build-only)"
  exit 0
fi
log "Starting production server: http://$HOSTNAME:$PORT"
if [[ "$COOKIE_SECURE" == true ]]; then
  printf '[setup] Secure cookies enabled. For mobile login/AR use an HTTPS tunnel or reverse proxy with matching SITE_URL.\n'
fi
export NODE_ENV=production
# Exec keeps the server in the foreground; Ctrl+C stops the actual process.
exec node scripts/start-standalone.mjs
