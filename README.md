# RemoteDesk

Phần mềm điều khiển máy tính từ xa kiểu UltraViewer, gồm:

- **App Windows** (`apps/desktop`, Electron): vừa cho người khác điều khiển máy này (Host), vừa điều khiển máy khác (Viewer). Giao diện theo chuẩn Windows 11.
- **Web viewer** (`apps/web`): điều khiển máy tính từ trình duyệt điện thoại, có chế độ Chạm / Touchpad và thanh phím đặc biệt. Thêm được vào màn hình chính như app (PWA).
- **Signaling server** (`apps/server`): chạy trên **Vercel**, dùng **Upstash Redis** để các function dùng chung trạng thái.
- **TURN relay**: dùng **Cloudflare Realtime TURN** (miễn phí 1.000 GB/tháng) cho trường hợp hai máy không kết nối thẳng được.

Kế hoạch chi tiết: [docs/PLAN.md](docs/PLAN.md).

Video và lệnh chuột/phím đi **thẳng giữa hai máy** (WebRTC, mã hóa DTLS-SRTP). Server chỉ dùng lúc ghép nối.

```
remote-desktop/
├─ apps/
│  ├─ desktop/   # Electron: main (chụp màn hình, nut-js giả lập chuột/phím), preload, renderer
│  ├─ server/    # Signaling trên Vercel Functions (api/ws.ts) + Upstash Redis
│  └─ web/       # Web viewer cho điện thoại (Vite)
└─ packages/
   ├─ protocol/  # Kiểu tin nhắn dùng chung (chỉ có type)
   └─ client/    # Signaling tự kết nối lại, xác thực, phiên Host/Viewer WebRTC, bắt chuột/phím
```

## Cách hoạt động

1. Mỗi máy Windows nhận một **ID 9 số cố định** và **mật khẩu tạm 6 ký tự** (đổi sau mỗi phiên).
2. Người điều khiển nhập ID + mật khẩu. Xác thực theo kiểu **challenge–response (HMAC-SHA256)**: mật khẩu không bao giờ đi qua mạng. Sai 5 lần thì khóa 15 phút.
3. Máy được điều khiển **luôn hiện hộp thoại Chấp nhận / Từ chối** (tự từ chối sau 30 giây). Khi đang bị điều khiển luôn có **banner** trên cùng màn hình với nút Tạm dừng và Ngắt kết nối.
4. Sau khi chấp nhận, hai máy kết nối WebRTC trực tiếp; nếu mạng chặn thì đi qua Cloudflare TURN.

## Chạy thử trên máy (không cần deploy)

Cần Node.js 20 trở lên.

```bash
npm install

# Cửa sổ 1: signaling server ở ws://localhost:8787 (tự dùng bộ nhớ trong nếu không có REDIS_URL)
npm run dev:server

# Cửa sổ 2: app Windows
npm run dev:desktop

# Cửa sổ 3 (tùy chọn): web viewer tại http://localhost:5173
npm run dev:web
```

Lưu ý khi thử web viewer: trình duyệt chỉ cho dùng mã hóa (`crypto.subtle`, cần cho bước xác thực) trên **HTTPS hoặc localhost**. Mở `http://<IP máy>:5173` từ điện thoại sẽ không đăng nhập được. Cách dễ nhất để thử trên điện thoại là deploy `apps/web` lên Vercel (có sẵn HTTPS), xem bên dưới.

Muốn thử hai máy trong cùng mạng LAN: chạy server trên một máy, trong app vào **Cài đặt** đổi địa chỉ thành `ws://<IP máy chạy server>:8787`.

## Deploy lên Vercel (miễn phí)

> Gói Hobby của Vercel chỉ dành cho dùng cá nhân, phi thương mại. Dùng cho công ty hoặc bán thì cần gói Pro.

### 1. Upstash Redis
Trong Vercel: **Storage / Marketplace → Upstash Redis → Create**, gắn vào project server. Hoặc tạo ở upstash.com rồi copy **địa chỉ TCP dạng `rediss://...`** vào biến `REDIS_URL`. Gói miễn phí: 256 MB, 500.000 lệnh/tháng (đủ cho khoảng 10 máy bật thường xuyên).

### 2. Cloudflare TURN
Cloudflare Dashboard → **Realtime → TURN Server → Create**. Lấy **Turn Token ID** và **API Token**.

### 3. Project signaling (`apps/server`)
- Vercel → Add New Project → chọn repo này → **Root Directory: `apps/server`**.
- Environment Variables: `REDIS_URL`, `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN`.
- Deploy xong, kiểm tra `https://<project>.vercel.app/api/health` phải trả `{"ok":true,"redis":true,"turn":true}`.
- Địa chỉ signaling là `wss://<project>.vercel.app/api/ws`.

Vercel đóng WebSocket khi function chạy hết thời gian tối đa (mặc định 5 phút). App đã tự kết nối lại ngay, giữ nguyên ID, nên người dùng không thấy gì. Phiên điều khiển đang chạy cũng không bị ảnh hưởng vì video đi thẳng giữa hai máy.

### 4. Project web viewer (`apps/web`)
- Add New Project lần nữa với cùng repo → **Root Directory: `apps/web`**.
- Environment Variable: `VITE_SIGNALING_URL=wss://<project-server>.vercel.app/api/ws`.

### 5. App Windows
Mở app → **Cài đặt** → dán `wss://<project-server>.vercel.app/api/ws` → Lưu.

## Kiểm tra

```bash
npm test   # mô phỏng truyền file: nguyên vẹn, bị sửa, bị mất khối
```

## Đóng gói file cài đặt Windows

```bash
npm run dist:desktop   # tạo bộ cài NSIS và bản portable trong apps/desktop/release
```

Chạy lệnh này **trên Windows** (nut-js có phần native). Bản chưa ký số sẽ bị SmartScreen cảnh báo; xem `electron-builder.yml` để cấu hình chứng chỉ ký số.

## Đã làm / còn mở

Đã có (Giai đoạn 0–5 trong kế hoạch):
- [x] ID cố định, mật khẩu tạm, challenge–response, khóa khi sai nhiều lần
- [x] Hộp thoại chấp nhận, banner đang bị điều khiển, tạm dừng, ngắt kết nối, lịch sử phiên
- [x] Chia sẻ màn hình chính, điều khiển chuột/phím, phím tắt nhanh (Win, Alt+Tab, Task Manager)
- [x] Chế độ chỉ xem, thống kê kết nối (độ trễ, FPS, Mbps, P2P hay relay)
- [x] Web viewer cho điện thoại: Chạm / Touchpad, chụm để phóng to, thanh phím đặc biệt, phím Ctrl/Alt/Win giữ được
- [x] Signaling trên Vercel + Upstash, TURN của Cloudflare
- [x] **Chat** hai chiều trong phiên (máy được điều khiển: thẻ "Đang được điều khiển" ở cửa sổ chính, nút Chat trên banner)
- [x] **Đồng bộ clipboard** (chữ): app Windows tự đồng bộ hai chiều; trên điện thoại dùng hai nút "Dán sang máy tính" / "Chép từ máy tính"
- [x] **Gửi file** từ máy điều khiển (Windows: nút Gửi file hoặc kéo thả; điện thoại: bảng Công cụ). File lưu ở `Downloads\RemoteDesk`, tên file được làm sạch, kiểm tra CRC32, tối đa 4 GB
- [x] **Chọn màn hình** khi máy có nhiều màn hình; tọa độ chuột đúng cả khi các màn hình có mức scale khác nhau
- [x] Mỗi quyền (chuột/phím, clipboard, nhận file) bật/tắt riêng trong hộp thoại chấp nhận

Việc còn mở (cần thử trên Windows thật):
- [ ] **Tọa độ trên màn hình scale 125%/150%**: đã chuyển sang `screen.dipToScreenPoint`, cần thử thực tế (`toPhysical()` trong `apps/desktop/src/main/input.ts`).
- [ ] **Gõ tiếng Việt từ điện thoại** (`{ t: 'text' }`) đang dùng `keyboard.type()` của nut-js; nếu ký tự có dấu không ra, cần viết thêm native addon gọi `SendInput` với `KEYEVENTF_UNICODE`.
- [ ] Gửi file theo chiều ngược lại (từ máy được điều khiển sang máy điều khiển), clipboard dạng ảnh.
- [x] Tự cập nhật qua GitHub Releases (`electron-updater`, tải ngầm, cài khi thoát app) và log lỗi ra `%APPDATA%\RemoteDesk\logs\main.log` (Giai đoạn 6)
- [ ] Ký số bộ cài (cần chứng chỉ code signing), crash report lên Sentry (cần DSN), đẩy bản phát hành lên GitHub bằng `electron-builder --publish always`.
- [ ] Windows service để điều khiển màn hình khóa và UAC (sau MVP).

## Lưu ý pháp lý và bảo mật

Chỉ dùng để điều khiển máy mà bạn có quyền và người dùng máy đó đồng ý. App cố ý **không có chế độ chạy ẩn**. Muốn cài lên máy công ty, hãy hỏi IT trước.
