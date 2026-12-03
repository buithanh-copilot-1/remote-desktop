# Kế hoạch xây dựng phần mềm Remote Desktop (kiểu UltraViewer)

> Bản chụp của tài liệu kế hoạch ngày 03/12/2026. Bản gốc (có thể chỉnh sửa, bình luận): https://claude.ai/artifact/NpVnt39kPhuVYiTEJEUWA2
>
> Code trong repo khác kế hoạch ở vài điểm: giao diện viết bằng HTML/CSS theo chuẩn Windows 11 thay vì Fluent UI React; dùng npm workspaces thay vì pnpm; phần dùng chung nằm ở `packages/client` thay vì `packages/viewer-ui`. Tiến độ thực tế xem mục "Đã làm / còn mở" trong README.


Dec 2, 2026 · @Bùi Thành

## Mục tiêu và phạm vi

Mục tiêu: trong khoảng 3 tháng làm part-time, một người làm ra được bản MVP. Bản này cho phép xem và điều khiển một máy Windows từ máy khác qua Internet, kết nối bằng ID và mật khẩu như UltraViewer.

**MVP sẽ có:**

- Xem màn hình máy kia theo thời gian thực, mục tiêu độ trễ dưới 300 ms trong cùng nước
- Điều khiển chuột và bàn phím
- Kết nối bằng ID 9 số và mật khẩu tạm, đổi mật khẩu sau mỗi phiên
- Máy được điều khiển phải bấm chấp nhận và luôn thấy đang có người kết nối
- Chạy được qua Internet, kể cả khi hai máy nằm sau router hoặc mạng 4G

**Chưa làm trong MVP:**

- Điều khiển màn hình đăng nhập Windows và cửa sổ UAC (cần Windows service chạy quyền SYSTEM)
- macOS và Linux
- Âm thanh, ghi lại phiên, nhiều người xem cùng lúc
- Truy cập không cần người ngồi trước máy (unattended access)

Ngôn ngữ chính được chọn là TypeScript với Electron, vì chỉ cần một ngôn ngữ cho cả app và server, và WebRTC có sẵn trong Electron. Nếu bạn muốn dùng C# hoặc Rust, kiến trúc vẫn giữ nguyên, chỉ đổi thư viện.

## Kiến trúc tổng thể

```mermaid
flowchart LR
  Host["Máy Host (được điều khiển)<br/>desktopCapturer chụp màn hình<br/>nut-js giả lập chuột, phím<br/>Popup chấp nhận + banner"]
  Viewer["Máy Viewer (người điều khiển)<br/>Hiển thị video<br/>Bắt chuột, phím, gửi tọa độ 0–1<br/>Nhập ID 9 số + mật khẩu"]
  Sig["Signaling server (Vercel + Upstash Redis)<br/>Cấp ID, chuyển tiếp xác thực<br/>Chuyển tiếp SDP offer/answer, ICE<br/>Cấp TURN credential tạm thời"]
  Turn["Cloudflare TURN: STUN + relay<br/>Tìm đường qua NAT<br/>Relay khi không đi thẳng được"]
  Host <-- "wss:// (TLS)" --> Sig
  Viewer <-- "wss:// (TLS)" --> Sig
  Host <== "WebRTC P2P: video + DataChannel (DTLS-SRTP)" ==> Viewer
  Host -. "dự phòng" .- Turn
  Viewer -. "dự phòng" .- Turn
```

Signaling server chỉ được dùng lúc bắt đầu phiên để ghép hai máy với nhau. Sau đó video và lệnh điều khiển đi thẳng giữa hai máy, và chỉ đi qua relay TURN khi mạng chặn kết nối trực tiếp.

## Công nghệ lựa chọn

Stack được chọn dựa trên WebRTC. Nó lo sẵn ba phần khó nhất là nén video, xuyên NAT và mã hóa, nên bạn chỉ còn phải viết phần chụp màn hình, điều khiển và server ghép nối.

| Thành phần | Công nghệ | Lý do |
| --- | --- | --- |
| App desktop (Host + Viewer chung 1 app) | Electron + TypeScript + React | Có sẵn `desktopCapturer` để chụp màn hình và WebRTC trong Chromium |
| Chụp màn hình | `desktopCapturer` + `getUserMedia` | Trả về MediaStream đưa thẳng vào WebRTC, không phải tự encode |
| Truyền video | WebRTC (codec VP8/H.264, Chromium tự chọn) | Tự điều chỉnh bitrate theo mạng |
| Truyền lệnh chuột, phím | WebRTC DataChannel | Độ trễ thấp, đã mã hóa DTLS |
| Giả lập chuột, phím trên Host | `@nut-tree/nut-js` (sau này có thể viết native addon gọi `SendInput`) | Chạy được trên Windows, không cần viết C++ ngay |
| Signaling server | Node.js + `ws` (WebSocket) | Nhỏ, chỉ chuyển SDP/ICE và quản lý ID. Deploy lên Vercel Functions |
| STUN/TURN | Cloudflare Realtime TURN (miễn phí 1.000 GB/tháng) | Relay khi hai máy không kết nối thẳng được |
| Lưu ID thiết bị | Upstash Redis (gói miễn phí) | Dùng chung giữa các Vercel Function, có pub/sub |
| Đóng gói | electron-builder (NSIS installer) + electron-updater | Có sẵn auto-update |

Điểm yếu của Electron: bộ cài nặng (khoảng 80–150 MB) và tốn RAM. Nếu sau này muốn nhẹ như UltraViewer, bạn có thể viết lại phần Host bằng Rust (dùng crate `webrtc-rs`) hoặc C#, mà không phải đổi server.

## Thiết kế giao diện

UI của MVP gồm 4 màn hình, đã vẽ sẵn trong [UI phần mềm Remote Desktop](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg). Mỗi màn hình được dựng ở giai đoạn cần đến nó, nên không phải làm hết UI ngay từ đầu.

| Màn hình | Máy | Thành phần chính | Dựng ở giai đoạn |
| --- | --- | --- | --- |
| [Cửa sổ chính](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg#artboard-Main) | Cả hai | ID 9 số, mật khẩu tạm có nút sao chép và tạo mới; ô nhập ID và mật khẩu đối tác; chọn chế độ Điều khiển / Chỉ xem / Truyền file; nút Kết nối; trạng thái kết nối server | 1 (bản thô), 3 (ID và mật khẩu thật) |
| [Yêu cầu kết nối](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg#artboard-Incoming) | Host | ID và tên máy người kết nối; chọn quyền (chuột và phím, clipboard, truyền file); Từ chối / Chấp nhận; tự từ chối sau 30 giây | 4 |
| [Banner đang được điều khiển](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg#artboard-HostBanner) | Host | Luôn nổi trên cùng; ai đang điều khiển, thời gian phiên; Tạm dừng điều khiển, Chat, Ngắt kết nối | 4 |
| [Cửa sổ điều khiển](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg#artboard-Session) | Viewer | Thanh công cụ: tên máy, độ trễ / FPS / P2P hay relay, chọn màn hình, truyền file, clipboard, chat, chất lượng, toàn màn hình, Ngắt; vùng video co theo cửa sổ; panel bên phải cho truyền file và chat | 1 (video), 2 (điều khiển), 5 (panel và thanh công cụ đầy đủ) |

Ngoài ra có 3 màn hình dành cho điện thoại, thuộc bản web cho Viewer ở giai đoạn 7:

| Màn hình | Thành phần chính |
| --- | --- |
| [Kết nối](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg#artboard-MobileConnect) | Ô nhập ID và mật khẩu cỡ lớn, tùy chọn Chỉ xem, danh sách máy gần đây kèm trạng thái trực tuyến |
| [Điều khiển khi xoay ngang](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg#artboard-MobileSession) | Màn hình máy tính toàn khung; thanh nổi chọn Chạm trực tiếp hoặc Touchpad, bàn phím, phím tắt, truyền file, Ngắt; nút chuột Trái, Phải; bảng hướng dẫn cử chỉ |
| [Bàn phím và phím đặc biệt](https://claude.ai/artifact/2NrEqogtAffkkA7DYGaoQg#artboard-MobileKeyboard) | Vùng đang gõ tự phóng to; Esc, Tab, Ctrl, Alt, Win giữ được như phím bấm kèm; phím mũi tên, Del, F1–12; phím tắt Ctrl+C, Ctrl+V, Ctrl+Z, Alt+Tab, Win+D |

Quy ước chung: giao diện theo chuẩn Windows 11 (Fluent Design). Nền Mica #F3F3F3, vùng nội dung #F9F9F9, thẻ trắng viền #E5E5E5 bo 8 px, nút và ô nhập bo 4 px cao 32 px. Font Segoe UI Variable, tiêu đề trang 28 px. Màu nhấn xanh Windows #005FB8, nút Ngắt kết nối màu đỏ #C42B1C. Thanh tiêu đề có nút thu nhỏ, phóng to, đóng rộng 46 px; điều hướng bên trái giống ứng dụng Settings; hộp thoại theo kiểu ContentDialog. Trên điện thoại, nút cao tối thiểu 44 px. Khi code: dùng thư viện Fluent UI React v9 (`@fluentui/react-components`) cho các control. Trong Electron, dùng `titleBarOverlay` để có nút cửa sổ chuẩn Windows và `backgroundMaterial: 'mica'` để có nền Mica thật.

## Lộ trình theo giai đoạn

Tổng cộng khoảng 11–14 tuần nếu làm 10–15 giờ mỗi tuần. Mỗi giai đoạn kết thúc bằng một bản chạy được. Chỉ chuyển sang giai đoạn tiếp theo khi đạt tiêu chí hoàn thành.

1. **Giai đoạn 0: Chuẩn bị (1 tuần)**
   - Học WebRTC cơ bản: offer/answer, ICE candidate, STUN và TURN. Nên làm demo gọi video giữa 2 tab trình duyệt.
   - Tạo monorepo gồm `apps/desktop` (Electron) và `apps/server` (Node), cài ESLint, Prettier, Git.
   - Hoàn thành khi: hai tab trình duyệt gọi video được cho nhau qua signaling tự viết.
2. **Giai đoạn 1: Xem màn hình trong mạng LAN (1–2 tuần)**
   - Host dùng `desktopCapturer` lấy stream màn hình chính rồi gắn vào `RTCPeerConnection`.
   - Viewer hiển thị stream trong thẻ `<video>`, scale vừa cửa sổ.
   - Signaling tối giản: Host đăng ký một mã, Viewer nhập mã đó để kết nối.
   - Hoàn thành khi: 2 máy cùng mạng xem được màn hình của nhau, độ trễ dưới 300 ms, không bị đứng sau 10 phút.
3. **Giai đoạn 2: Điều khiển chuột và bàn phím (1–2 tuần)**
   - Viewer bắt sự kiện mousemove, click, wheel, keydown và keyup trên thẻ `<video>`.
   - Gửi tọa độ chuẩn hóa về khoảng 0–1 qua DataChannel. Host tự nhân với độ phân giải thật của mình, có tính hệ số DPI scaling.
   - Host giả lập bằng nut-js. Cần xử lý tổ hợp phím (Ctrl, Alt, Shift) và bàn phím tiếng Việt (Unikey).
   - Giới hạn mousemove khoảng 60 lần mỗi giây để không nghẽn kênh.
   - Hoàn thành khi: mở được Notepad trên máy kia, gõ được tiếng Việt có dấu, kéo thả được cửa sổ.
4. **Giai đoạn 3: Chạy qua Internet bằng ID và mật khẩu (2 tuần)**
   - Deploy signaling lên Vercel, có sẵn TLS (`wss://`).
   - Dùng Cloudflare Realtime TURN, cấu hình `iceServers` gồm STUN và TURN, signaling gọi API Cloudflare để cấp credential tạm thời cho mỗi phiên. App tự kết nối lại khi Vercel đóng WebSocket.
   - Server cấp cho mỗi máy một ID 9 số cố định. Mật khẩu tạm 6 ký tự được sinh trên máy Host.
   - Server chỉ kiểm tra hash của mật khẩu, không lưu mật khẩu gốc.
   - Hoàn thành khi: máy dùng Wi-Fi nhà kết nối được vào máy phát 4G từ điện thoại. Thử thêm trường hợp chặn UDP để ép đi qua TURN.
5. **Giai đoạn 4: Bảo mật và xác nhận (2 tuần)**
   - Thực hiện mọi mục trong phần Bảo mật bắt buộc bên dưới.
   - Hoàn thành khi: chạy hết danh sách kiểm tra bảo mật mà không có mục nào bị hở.
6. **Giai đoạn 5: Tính năng phụ (2–3 tuần)**
   - Đồng bộ clipboard (chữ) hai chiều.
   - Truyền file qua DataChannel: chia chunk 16 KB, có thanh tiến trình.
   - Chọn màn hình khi máy có nhiều màn hình, chế độ xem không điều khiển, chat.
   - Hiển thị chất lượng kết nối (độ trễ, FPS, đang đi thẳng hay qua relay).
   - Hoàn thành khi: gửi được file 500 MB trọn vẹn, kiểm tra bằng checksum.
7. **Giai đoạn 6: Đóng gói và phát hành (2 tuần)**
   - Tạo installer bằng electron-builder, thêm auto-update.
   - Ký số bộ cài (code signing) để Windows SmartScreen và antivirus không chặn.
   - Thêm log lỗi và crash report (ví dụ Sentry).
   - Hoàn thành khi: cài trên một máy Windows sạch không bị cảnh báo và tự cập nhật được lên bản mới.
8. **Giai đoạn 7: Bản web cho Viewer, kể cả điện thoại (3–4 tuần, làm sau MVP)**
   - Mục đích: người điều khiển mở trình duyệt là dùng được, không cần cài gì. Máy được điều khiển vẫn bắt buộc cài app Windows.
   - Tách phần giao diện Viewer (video, bắt chuột và phím, panel file và chat) thành gói dùng chung `packages/viewer-ui`, chạy được cả trong Electron lẫn trình duyệt.
   - Tạo `apps/web` build bằng Vite, host tĩnh trên cùng VPS (ví dụ `app.<tên miền>`), dùng chung signaling server và TURN.
   - Xử lý giới hạn của trình duyệt: phím Windows, Alt+Tab, Ctrl+W bị trình duyệt hoặc hệ điều hành giữ lại. Dùng Keyboard Lock API khi ở chế độ toàn màn hình (Chrome, Edge), và thêm menu gửi tổ hợp phím đặc biệt.
   - Clipboard cần người dùng cấp quyền trong trình duyệt. File nhận về đi qua mục tải xuống của trình duyệt.
   - Hỗ trợ điện thoại: giao diện co theo màn hình nhỏ, dùng tốt khi xoay ngang. Có hai cách điều khiển là Chạm trực tiếp và Touchpad (kéo 1 ngón để di chuột, chạm 2 ngón để click phải, kéo 2 ngón để cuộn, chụm để phóng to). Có thanh phím đặc biệt (Esc, Tab, Ctrl, Alt, Win, phím mũi tên, phím tắt) nằm trên bàn phím của điện thoại. Chữ gõ trên điện thoại được gửi sang máy tính dưới dạng Unicode để tiếng Việt không bị lỗi. Thêm một tuần cho phần này.
   - Bảo mật: đặt Content-Security-Policy chặt, không lưu mật khẩu vào localStorage, phiên tự hết hạn khi đóng tab.
   - Hoàn thành khi: dùng Chrome trên một máy chưa cài gì, nhập ID và mật khẩu là điều khiển được máy Host, gõ được tiếng Việt và nhận được file.
9. **Sau MVP (tùy chọn)**
   - Windows service chạy quyền SYSTEM để điều khiển được UAC và màn hình đăng nhập, kèm truy cập không cần người ngồi trước máy.
   - Viết lại Host bằng Rust hoặc C# cho nhẹ, thêm bản cho macOS.

## Bảo mật bắt buộc

Phần mềm remote mở cửa vào máy người dùng, nên mỗi mục dưới đây phải xong trước khi cho người khác dùng.

- [ ] Máy Host luôn hiện hộp thoại “Chấp nhận / Từ chối” khi có người kết nối
- [ ] Trong suốt phiên, Host luôn hiện thanh thông báo “Đang được điều khiển bởi …” có nút Ngắt kết nối
- [ ] Không có chế độ chạy ẩn. App có icon ở khay hệ thống và cửa sổ hiển thị rõ ràng
- [ ] Mật khẩu tạm sinh ngẫu nhiên bằng `crypto.randomInt`, đổi sau mỗi phiên
- [ ] Kiểm tra mật khẩu bằng challenge–response (HMAC), mật khẩu không bao giờ đi qua mạng dưới dạng chữ thường
- [ ] Chặn dò mật khẩu: sai 5 lần thì khóa ID đó 15 phút, rate limit theo IP trên signaling server
- [ ] Chỉ dùng `wss://` (TLS), không có `ws://` trên production
- [ ] TURN dùng credential có hạn (TTL vài giờ), không nhúng user/pass cố định vào app
- [ ] So khớp fingerprint DTLS của WebRTC với thông tin đã xác thực, để server signaling không thể đứng giữa nghe lén
- [ ] Host kiểm tra mọi lệnh nhận qua DataChannel: chỉ nhận đúng định dạng, không bao giờ chạy lệnh shell từ xa
- [ ] Truyền file cần Host xác nhận, chặn tên file có `..` (path traversal)
- [ ] Electron: bật `contextIsolation`, tắt `nodeIntegration` trong renderer, đặt Content-Security-Policy
- [ ] Ghi log các phiên (ai, khi nào, bao lâu) trên máy Host để người dùng tự xem lại

Lưu ý pháp lý: nếu phần mềm bị dùng để truy cập máy người khác mà không được đồng ý thì đó là vi phạm pháp luật. Ba mục đầu tiên giúp phần mềm không bị dùng sai mục đích, đồng thời giúp antivirus không nhận nhầm là trojan.

## Hạ tầng: Vercel + Upstash + Cloudflare TURN

Đã chốt dùng Vercel cho trang web và signaling, chi phí 0đ khi còn trong hạn mức miễn phí. Vercel không làm TURN và không giữ trạng thái chung giữa các function, nên cần thêm hai dịch vụ miễn phí bù vào.

| Thành phần | Nền tảng | Gói miễn phí | Ghi chú |
| --- | --- | --- | --- |
| Trang web cho điện thoại (`apps/web`) | Vercel | Hobby | Push GitHub là tự deploy, có sẵn HTTPS |
| Signaling (`apps/server`) | Vercel Functions + WebSocket | Hobby | Kết nối bị đóng khi function chạy hết thời gian tối đa, mặc định 5 phút. App phải tự kết nối lại ([tài liệu](https://vercel.com/docs/functions/websockets)) |
| Danh sách máy online, chuyển tin giữa các function | Upstash Redis | 256 MB, 500.000 lệnh/tháng | Mỗi kết nối có thể rơi vào một function khác nhau, nên Host và Viewer gặp nhau qua Redis pub/sub ([giá](https://upstash.com/pricing/redis)) |
| TURN relay | Cloudflare Realtime TURN | 1.000 GB/tháng | Vượt thì $0,05/GB. STUN miễn phí ([giá](https://developers.cloudflare.com/realtime/turn/faq/)) |

**Lưu ý quan trọng:** gói Hobby của Vercel chỉ dành cho mục đích cá nhân, phi thương mại ([quy định](https://vercel.com/docs/limits/fair-use-guidelines)). Dùng cho bản thân thì ổn. Nếu sau này bán hoặc cho công ty dùng thì cần nâng lên gói Pro ($20/tháng).

**Các bước triển khai:**

1. Đưa monorepo lên GitHub, tạo 2 project trên Vercel trỏ vào `apps/web` và `apps/server`.
2. Thêm Upstash Redis từ Vercel Marketplace. Biến môi trường kết nối được điền sẵn vào project.
3. Tạo TURN key trên Cloudflare Realtime, lưu key ID và token vào biến môi trường của `apps/server`. Signaling gọi API Cloudflare để cấp credential TURN tạm thời cho mỗi phiên.
4. Viết signaling theo kiểu không giữ trạng thái: khi Host kết nối, ghi `device:<ID> = online` vào Redis kèm thời hạn; tin nhắn gửi cho máy nào thì publish vào kênh của máy đó.
5. App Windows và bản web tự kết nối lại ngay khi WebSocket bị đóng, kèm backoff, để Host luôn sẵn sàng nhận kết nối.
6. Kiểm tra TURN bằng trang Trickle ICE của WebRTC samples: phải thấy candidate loại `relay`.

Ước tính số lệnh Redis: một máy Host luôn bật, cứ 5 phút kết nối lại một lần, tốn khoảng 25.000–30.000 lệnh/tháng. Gói miễn phí đủ cho khoảng 10 máy. Nếu sau này cần giữ kết nối lâu hơn hoặc phục vụ nhiều máy, có thể chuyển signaling sang một VPS nhỏ mà không phải sửa app.

## Rủi ro thường gặp và cách xử lý

Các lỗi hay gặp nhất nằm ở mạng và ở quyền của Windows, không nằm ở phần video.

| Rủi ro | Dấu hiệu | Cách xử lý |
| --- | --- | --- |
| Không kết nối được qua mạng công ty hoặc 4G | ICE báo `failed`, chỉ có candidate `host` | Bật TURN qua TCP/TLS cổng 443, kiểm tra bằng `iceTransportPolicy: "relay"` |
| Click lệch vị trí | Click trên Viewer rơi sai chỗ trên Host | Chuẩn hóa tọa độ 0–1, nhân với kích thước thật và hệ số DPI scaling của từng màn hình |
| Không điều khiển được app chạy quyền Admin | Click vào Task Manager hoặc cửa sổ UAC không có tác dụng | Chạy Host bằng quyền Admin. Muốn xử lý triệt để thì cần Windows service (giai đoạn sau MVP) |
| Antivirus chặn hoặc xóa app | Windows Defender báo độc hại, SmartScreen cảnh báo | Ký số bộ cài, không chạy ẩn, gửi file lên Microsoft để kiểm tra false positive |
| Gõ tiếng Việt bị lỗi | Mất dấu hoặc dấu bị nhân đôi | Gửi mã phím vật lý (`code`) thay vì ký tự để Unikey trên Host tự xử lý, hoặc có chế độ gửi Unicode |
| Hình mờ hoặc giật | FPS thấp, chữ nhòe | Đặt `contentHint = "text"` cho video track, ưu tiên độ nét hơn FPS, giới hạn độ phân giải tối đa |
| Tốn băng thông TURN | Vượt 1.000 GB miễn phí của Cloudflare | Giới hạn bitrate cho phiên đi qua relay, theo dõi tỷ lệ phiên phải dùng relay |
| Bỏ dở vì quá sức | Một giai đoạn kéo dài gấp đôi kế hoạch | Giữ phạm vi MVP, để tính năng phụ sang sau, tham khảo cách RustDesk xử lý từng phần |

## Cấu trúc dự án và bước đầu tiên

Dự án được tổ chức dạng monorepo, với một gói protocol dùng chung để app và server không bị lệch định dạng tin nhắn.

```
remote-desk/
├─ apps/
│  ├─ desktop/            # Electron app (Host + Viewer)
│  │  ├─ src/main/        # main process: desktopCapturer, nut-js, tray, IPC
│  │  ├─ src/preload/     # contextBridge, chỉ lộ API cần thiết
│  │  └─ src/renderer/    # React UI, RTCPeerConnection, <video>
│  ├─ server/             # signaling trên Vercel Functions + Upstash Redis
│  └─ web/                # bản web cho Viewer (giai đoạn 7)
├─ packages/
│  ├─ protocol/           # kiểu TypeScript cho tin nhắn signaling + DataChannel
│  └─ viewer-ui/          # UI Viewer dùng chung cho Electron và web (giai đoạn 7)
├─ infra/                # vercel.json, mẫu biến môi trường
└─ package.json          # pnpm workspaces
```

**Định dạng tin nhắn DataChannel gợi ý** (JSON trước, sau này đổi sang binary nếu cần):

```
{ "t": "mm", "x": 0.512, "y": 0.233 }            // di chuột
{ "t": "md", "b": 0 } / { "t": "mu", "b": 0 }   // nhấn / nhả chuột
{ "t": "wh", "dy": -120 }                         // cuộn
{ "t": "kd", "code": "KeyA" } / { "t": "ku", "code": "KeyA" }
```

**Làm ngay tuần này:**

- [ ] Cài Node.js LTS, pnpm, VS Code
- [ ] Đọc và chạy thử ví dụ “peer connection” trong WebRTC samples
- [ ] Tạo monorepo theo cấu trúc trên, dựng Electron bằng template electron-vite
- [ ] Viết signaling server 50 dòng: phòng theo mã, chuyển tiếp offer/answer/ICE
- [ ] Cho Host chia sẻ màn hình sang Viewer trên cùng máy (2 cửa sổ) — xong bước này là qua 70% của Giai đoạn 1

Tài liệu nên tham khảo: tài liệu WebRTC trên MDN, mã nguồn RustDesk (cách họ xử lý input và relay), tài liệu Electron về `desktopCapturer` và bảo mật (Security checklist).
