/**
 * Điểm vào trên Vercel: wss://<project>.vercel.app/api/ws
 *
 * Theo tài liệu Vercel, file api/*.ts có thể export một http.Server dùng thư viện `ws`.
 * Lưu ý: Vercel đóng kết nối khi function chạy hết thời gian tối đa (mặc định 5 phút),
 * nên app phía client luôn tự kết nối lại (xem packages/client/src/signaling.ts).
 */
import { createSignalingServer } from '../src/signaling';

export default createSignalingServer();
