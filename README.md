# Everie / Hanoia E-Commerce Website

Website thương mại điện tử và trang quản trị (Admin Dashboard) xây dựng trên Next.js App Router, Tailwind CSS và shadcn/ui.

## Công nghệ sử dụng
- **Framework**: Next.js 16 (App Router, React 19, TypeScript)
- **Styling**: Tailwind CSS v4, Base UI / Radix primitives, Lucide React
- **Data & Store**: File-based atomic JSON storage (`data/cms-store.json`) & API routes

## Cấu trúc thư mục chính
```
src/
  app/
    (storefront)/       # Giao diện người dùng mua sắm (Storefront)
    admin/              # Trang quản trị quản lý sản phẩm, đơn hàng, người dùng, cài đặt
    api/                # Next.js API Routes (CRUD products, categories, orders, auth...)
  components/           # UI Components (Storefront, Admin, Common)
  context/              # React Contexts (Cart, Auth, Theme, Settings, Language)
  hooks/                # Custom hooks
  lib/                  # Utilities & Store data layer
  types/                # TypeScript interface definitions
public/                 # Ảnh, media & static assets
data/                   # Dữ liệu lưu trữ JSON (cms-store.json)
```

## Hướng dẫn cài đặt và chạy dự án

### Chạy trọn bộ local/demo bằng một lệnh

Yêu cầu Node.js 22+, npm, Bash và kết nối Internet khi cache model chưa có.
Từ thư mục repo (hoặc source ZIP đã giải nén):

```bash
COOKIE_SECURE=true HOSTNAME=127.0.0.1 PORT=3005 npm run setup:start
```

Lệnh cài dependencies từ lockfile, chạy postinstall trực tiếp (vì
`.npmrc` tắt lifecycle hooks), kiểm tra FFmpeg/FFprobe và libx264,
chuẩn bị tài nguyên AI, build và chạy Next.js production ở foreground.
Mặc định bind 127.0.0.1:3005, secure cookie bật; Ctrl+C để dừng.
Không ghi đè .env, session secret, CMS, AR registry hoặc uploads hiện có.
Nếu sản phẩm AR cũ đã publish chưa có foreground.png, script chuẩn bị mask
một lần trên máy host bằng Chromium headless và model SlimSAM đã tải.
Chỉ tạo file còn thiếu, không sửa registry; nếu thất bại vẫn chạy server với
fallback hiện tại. Chromium chỉ được tải khi có ảnh cũ cần xử lý.
Linux thiếu thư viện Chromium: cài theo hướng dẫn Playwright của hệ điều hành.
Có thể chạy riêng khi server đã dừng: `npm run ar:foreground -- --check`
và `npm run ar:foreground` (cần Chromium đã cài).
Nếu dùng Cloudflare Tunnel, đặt SITE_URL đúng URL HTTPS public hiện tại
(ví dụ truyền biến môi trường khi chạy); script không tự tạo tunnel hay
thay đổi cấu hình domain production. Với demo HTTP thuần, chỉ đặt
COOKIE_SECURE=false khi thực sự cần và hiểu giới hạn bảo mật.

Chỉ cài đặt và build, không chạy server: `npm run setup:start -- --build-only`.
Sau khi build xong, chạy lại không cần cài/build: `HOSTNAME=127.0.0.1 PORT=3005 npm start`.
Launcher dùng `.next/standalone/server.js` thay vì `next start`, liên kết
`data`, `public` và `.next/static` về thư mục gốc (không sao chép model hoặc
uploads). Nếu phát hiện dữ liệu standalone khác với dữ liệu gốc, launcher
báo lỗi và giữ nguyên cả hai để tránh mất dữ liệu. Docker production vẫn
chạy `node server.js` trong image với các volume hiện có.
Không dùng lệnh này thay cho `deploy/production.sh` trên VPS production.

Nếu npm báo EALLOWSCRIPTS khi gọi qua npm run, chạy trực tiếp:
```bash
env -u npm_config_allow_scripts -u NPM_CONFIG_ALLOW_SCRIPTS \
  COOKIE_SECURE=true HOSTNAME=127.0.0.1 PORT=3005 bash scripts/setup-and-start.sh
```
Script tự loại bỏ hai biến allow-scripts được kế thừa trong tiến trình con
trước khi cài dependencies. Không sửa .npmrc của người dùng; npm ci vẫn
chạy với --ignore-scripts để giữ chính sách cài đặt an toàn. MindAR và native canvas không còn là dependencies.

### 1. Cài đặt dependencies
```bash
npm install
```

### 2. Chạy môi trường Development
```bash
npm run dev
```
Mở [http://localhost:3000](http://localhost:3000) trên trình duyệt để xem trang bán hàng.
Trang quản trị: [http://localhost:3000/admin](http://localhost:3000/admin).

### 3. Build & kiểm tra
```bash
npm run typecheck   # Kiểm tra lỗi TypeScript
npm run build       # Build production
npm run start       # Chạy server production
```

## EVERIE + AR: one application, one account

The canonical Next.js application handles storefront, administration and AR.
EVERIE's existing signed HttpOnly everie_session cookie authenticates all AR
operations. AR has no login route of its own; use the existing /login.

### Persistence — the same approach as the EVERIE CMS

| Data | Private/public container path | Persistent VPS mount |
| --- | --- | --- |
| EVERIE CMS, users and orders | data/cms-store.json | /opt/everievn/data |
| AR artworks, views and collections | data/ar-artworks.json | /opt/everievn/data |
| EVERIE public media | public/uploads/ | /opt/everievn/public/uploads |
| AR images, foreground PNG, MP4/WebM, GLB and legacy .mind files | public/uploads/ar/<artwork-uuid>/ | /opt/everievn/public/uploads |

**Do not place credentials, passwords, user collections or database JSON in
public/**. Files under public/ are web-accessible; only intentionally public
AR media belongs there. Private AR JSON is atomically written in data/ with a
serialized queue. Use a **single application writer** as the EVERIE CMS does.

### Features and URLs

- / — EVERIE e-commerce, customer accounts, orders and checkout.
- /admin, /admin/ar — shared EVERIE administration; /admin/ar contains AR overview, all-creators product management, drafts, edit/delete, and in-place create/publish dialogs.
- /gallery — published AR products, newest shelf, popular sorting and views.
- /ar, /ar/[slug], /art/[slug] — AR camera, QR links, artwork details.
- /create — public image + video publishing using the shared EVERIE session. Legacy /studio and /studio/products redirect to /admin/ar; no independent AR management UI remains.
- /collection — saved AR discoveries under one EVERIE user account.
- /api/artworks/uploads — server upload with signed EVERIE cookie, origin
  checks, owner checks, content sniffing, 6 MB limit and short-lived path token.
- /uploads/ar/... — public media, including .mind and HTTP Range for video.

Product linking, storefront CMS and GLB configurator remain unchanged.

### Ready-to-run production handoff

See [deploy/HANDOFF.md](deploy/HANDOFF.md) for the no-source-edit production
configuration, preflight, automatic backup/deploy/smoke/rollback, and
verification requirements. Existing production secrets, accounts and mounts
are preserved. Run ./deploy/production.sh check before deployment.

### Đóng gói source để release

Chạy từ repo Git (cần Node.js và Git), sau khi commit các thay đổi:

```bash
npm run release:zip
# Hoặc đóng gói một tag/commit cụ thể:
npm run release:zip -- v1.0.0
```

Kết quả: `dist/releases/everievn-source-<commit12>.zip` và file
`.zip.sha256` đi kèm. ZIP chứa snapshot source đã commit, lockfile,
Dockerfile, script cài tài nguyên, public assets được quản lý trong Git
và hướng dẫn deploy. Không chứa Git history, file chưa commit, node_modules,
build output, model AI tải lại, uploads hay dữ liệu/secret runtime.
Script từ chối các đường dẫn riêng tư đã bị commit nhầm; đây không phải
công cụ quét toàn bộ nội dung tìm secrets. Kiểm tra checksum sau khi tải:

```bash
cd dist/releases
sha256sum -c everievn-source-<commit12>.zip.sha256
```

Giải nén rồi dùng quy trình trong deploy/HANDOFF.md. Model AI được tải và
kiểm tra khi build; giữ nguyên private deploy/.env và volumes trên server.
Script tạo ZIP local; workflow GitHub Actions **Release source ZIP** dùng
chính script này để tự động publish GitHub Release và đính kèm ZIP + SHA-256.

Sau khi workflow đã được merge vào `main`, vào GitHub → Actions →
Release source ZIP → Run workflow, chọn branch `main` và nhập tag phiên bản
(ví dụ `v1.2.3` hoặc `v1.2.3-rc.1`). Workflow tự tạo tag nếu chưa tồn tại.
Hoặc push một version tag trỏ vào commit thuộc main:

```bash
git switch main
git pull --ff-only
git tag v1.2.3
git push origin v1.2.3
```

Workflow kiểm tra ZIP và checksum, chạy CI đầy đủ, sau đó mới tạo Release
bằng GITHUB_TOKEN (job publish có contents:write). Tag prerelease được đánh
dấu tương ứng. Không ghi đè tag hoặc Release cũ. Tải hai file từ mục
Releases trên GitHub; kiểm tra checksum như trên. Pull request chỉ kiểm thử
đóng gói và lưu Actions artifact, không publish Release. Nếu repository
hoặc organization hạn chế quyền ghi/tag, publish sẽ báo lỗi; cần cho phép
GITHUB_TOKEN tạo release/tag theo chính sách hiện hành.

### VPS deployment sequence

1. Verify trusted SSH host key and access, then back up
   /opt/everievn/data and /opt/everievn/public/uploads.
2. Keep the existing SESSION_SECRET and other EVERIE settings in the private
   deploy/.env.
3. Run docker compose --env-file deploy/.env -f deploy/docker-compose.vps.yml config --quiet.
4. Build and deploy the single app container using existing vms_edge network
   and original EVERIE volumes.
5. Smoke-test shop, login/logout, Gallery, create/publish, Studio ownership,
   collection/view counters and /uploads/ar/ on HTTP Range. Validate physical
   camera tracking and video sync in Safari iOS and Chrome Android.

Maintain a rollback image and a private backup. ffmpeg/ffprobe for source MOV
conversion are included in the Docker runner. Before deployment, run npm run check.

For the **Fogewise standalone systemd demo**, FFmpeg/FFprobe are *not* bundled
by Next.js standalone output. Install the authenticated Ubuntu `ffmpeg` package
on the host and verify both commands are reachable by the service account:

```bash
sudo apt-get update
sudo apt-get install --no-install-recommends ffmpeg
sudo -u ar-art-integrated ffprobe -version
sudo -u ar-art-integrated ffmpeg -encoders | grep libx264
```

The AR video conversion endpoint now checks both tools **before** uploading the
original MOV/MP4/WebM; without them it responds with a server-unavailable error
instead of incorrectly reporting that the video is unreadable. Source limits
remain 240 MB and 60 seconds; the finished AR MP4 must be at most 6 MB.

## Production EVERIE (everievn.com)

Trên VPS production hiện có, từ source mới hoặc ZIP đã giải nén:

```bash
sudo bash deploy/setup-server.sh
```

Một lệnh từ ZIP đã giải nén: cài công cụ host còn thiếu, build Docker với
npm packages (bao gồm native optional dependencies), chạy postinstall để
cài FFmpeg/FFprobe, libheif và tải AI assets, backup và chạy web.
Node.js host có sẵn; không cài Cloudflared, Chromium hoặc chạy test trong setup.
Giữ readiness HTTPS để rollback an toàn. Foreground cũ là maintenance opt-in
(EVERIE_BACKFILL_LEGACY_FOREGROUND=1). Giữ nguyên production data, uploads, SESSION_SECRET và proxy.
Xem [hướng dẫn bàn giao production](deploy/HANDOFF.md) về điều kiện cần có
và rollback. Không dùng `setup:start` (local/demo) để thay thế deployment này.
