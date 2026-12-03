# Production handoff — EVERIE + AR

## One app and one account

The same Next.js service serves EVERIE commerce, administration and AR at
/gallery, /ar, /create, /studio/products and /collection. Authentication
uses the existing signed HttpOnly everie_session cookie, its original
SESSION_SECRET and the existing EVERIE CMS user store. There is no
separate AR login or user database; use EVERIE /login.

Fogewise demo and EVERIE production are different hosts with separate
private data and cookies. Never move Fogewise demo credentials, sessions,
or CMS seed data to the production VPS.

## Existing production volumes

| Data | VPS path | Container path |
| --- | --- | --- |
| CMS, accounts, orders | /opt/everievn/data/ | /app/data |
| AR, views, collections | /opt/everievn/data/ar-artworks.json | /app/data/ar-artworks.json |
| Public media + uploads | /opt/everievn/public/uploads/ | /app/public/uploads |

Only public images/videos/.mind/GLB assets belong under public. Never store
credentials, private Collections, or user records in public. Use only
ONE web container writing to these JSON files.

The preflight refuses missing or malformed existing CMS data to avoid
seeding demo accounts in production. Production data and upload dirs must
be writable by UID:GID 1000:1000 (official Node image user).

## Requirements

On the production VPS: provider-verified SSH host key, Docker with Compose
v2, Node 22+, Python 3, curl, tar, sha256sum, free backup capacity,
existing network vms_edge, and a production TLS reverse proxy routing
everievn.com to everievn-web:3000 on that network.

Do NOT use the Fogewise SSH alias for production deployment.

## Configure once, no source edits

If production already has deploy/.env, retain it, especially the original
SESSION_SECRET. Do not overwrite it with the example or rotate the signing key.
For a new deployment against an existing production CMS:

~~~bash
cp deploy/.env.production.example deploy/.env
chmod 600 deploy/.env
# Supply the SAME existing production SESSION_SECRET in deploy/.env.
# SITE_URL and volume/network/container defaults already target EVERIE VPS.
~~~

Optional SMTP_* and HUNYUAN3D_* keys belong in deploy/.env and are forwarded
into the container at runtime. Generate 3D only works when a functioning
HUNYUAN3D_API_URL is configured. There are no new GLB processing steps.

The application origin is SITE_URL=https://everievn.com. The runtime
CSRF checks expect this HTTPS origin. COOKIE_SECURE must not be false.

## One-command production deployment

From the updated source checkout or extracted release ZIP on the **existing**
EVERIE VPS, run:

~~~bash
sudo bash deploy/setup-server.sh
~~~

This uses https://everievn.com with Secure cookies, binds the web container
to 0.0.0.0:3000 inside the existing vms_edge network, and publishes no new
host port. It installs missing host prerequisites from configured trusted
Debian/Ubuntu apt repositories and invokes the existing safe deploy pipeline.
Host Node is provisioned by the operator, without automatic setup/version probing.
Docker explicitly runs postinstall to install FFmpeg/FFprobe, libheif and codec
libraries in the shared builder/runner base and prepare DINOv2, SlimSAM, ONNX
and WASM before build. Locked npm dependencies include native optional packages.
Normal deploy does not install Chromium or Cloudflared, or run test suites.
Legacy foreground maintenance is opt-in via EVERIE_BACKFILL_LEGACY_FOREGROUND=1;
the existing isolated maintenance image then generates missing masks.
The previous web remains running during build/preparation. Use a low-write
maintenance window; existing backup semantics are unchanged.

A real existing production CMS, original SESSION_SECRET and private
deploy/.env (mode 600) are required. For source ZIP upgrades point to the
existing env with `sudo env EVERIE_ENV_FILE=/absolute/path/to/existing.env bash deploy/setup-server.sh`.
The script never creates demo users, changes DNS, TLS, proxy or firewall,
replaces an existing Docker installation, or removes volumes. Existing
HTTPS proxy and network must already route the domain to everievn-web:3000.
If Docker Compose/Buildx packages are unavailable, configure the appropriate
official Docker apt repository first. A clean VPS without production data
and a proxy needs separate authorized provisioning. Optional SMTP and
Hunyuan3D services still require their actual configuration.
Run the same command with `--check` to install prerequisites and preflight
without building or switching containers.

## Deploy, verify and roll back

Run from the repository root on the production VPS:

~~~bash
./deploy/production.sh check
./deploy/production.sh deploy
./deploy/production.sh smoke
# Or create a backup without deploying:
./deploy/production.sh backup
~~~

Check validates: HTTPS origin, session secret, existing CMS, AR registry
schema (when present), writable host mounts, existing proxy network,
and current container mount consistency.

Deploy creates a dated backup of both mounted directories with checksums,
tags the previous image for rollback, builds/starts the integrated app,
waits for health, and runs anonymous HTTP and public HTTPS smoke tests.
It does NOT run docker down --volumes, prune, or overwrite CMS data.

The build automatically prepares pinned physical AR model resources (Transformers.js, ONNX WASM, DINOv2 q8 and SlimSAM). The explicit `npm run build` and `npm run dev` commands invoke `npm run ar:assets`, including when `.npmrc` sets `ignore-scripts=true`. After a standalone `npm ci`, use `npm run postinstall` (existing tools plus AR resources) or `npm run ar:assets` (AR resources only); automatic hooks remain disabled for reproducible dependency installation; MindAR and native canvas are no longer required. Docker invokes the explicit build command. The builder needs outbound HTTPS to unpkg.com and huggingface.co (including their download redirects) on cache misses. Verified assets are cached by release and copied into the image, not into the private data/upload volumes. The browser uses only same-origin asset URLs. A failed integrity/download check aborts the build before replacing the running container; smoke checks asset availability and size after deployment.

The /api/health endpoint returns 200 only if data and uploads are readable
and writable, 503 otherwise. No account or filesystem content is exposed.

Backups are stored under /opt/everievn/backups/handoff-... (override with
EVERIE_BACKUP_ROOT). Transfer a copy offsite. The tar backup runs while
requests may still modify data; schedule a low-write maintenance window
for a consistent full snapshot.

To restore the previous application image (without changing CMS/media):

~~~bash
./deploy/production.sh rollback /opt/everievn/backups/handoff-YYYYMMDDTHHMMSSZ-XXXXXXXX
~~~

A full data restore must be handled separately, after verifying checksums
and obtaining approval. Rollback does not automatically replace private data.

## Acceptance checklist

- Public homepage, /gallery, /ar, /login and published /ar/[slug] return 200.
- AR scanning works for guests; saving a recognized work uses the shared
  EVERIE account and is protected by HTTP 401 for guests.
- Existing EVERIE admin, customer login, catalog and orders remain intact.
- Uploaded images/.mind/GLB return 200, MP4 range requests return 206.
- Verify complete create/upload/publish/Collection flows with real accounts.
- Test image tracking and video stability on physical iOS Safari and Android
  Chrome devices before final acceptance.

Source and CI tests cannot substitute for verifying the real production
SSH key, secrets, existing CMS, proxy or mobile-camera behavior.
