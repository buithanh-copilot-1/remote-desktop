/**
 * Giao thức của RemoteDesk.
 *
 * File này CHỈ chứa type (không có code chạy), để server trên Vercel, app Electron
 * và web viewer đều import bằng `import type` mà không cần build.
 *
 * Có 3 tầng tin nhắn:
 *  1. ClientToServer / ServerToClient: giữa app và signaling server (WebSocket).
 *  2. PeerMessage: giữa Host và Viewer, đi "xuyên qua" server trong tin { t: 'relay' }.
 *     Server không đọc nội dung, chỉ chuyển tiếp theo địa chỉ.
 *  3. InputEvent: lệnh chuột/phím, đi thẳng P2P qua WebRTC DataChannel.
 */

/** Địa chỉ trên signaling server: máy Host là "dev:<ID 9 số>", Viewer là "tmp:<ngẫu nhiên>". */
export type Address = `dev:${string}` | `tmp:${string}`;

export type Role = 'host' | 'viewer';

/** Cấu hình ICE server truyền thẳng vào RTCPeerConnection. */
export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

// ---------------------------------------------------------------------------
// 1. App <-> signaling server
// ---------------------------------------------------------------------------

export type ClientToServer =
  /** Mở đầu mỗi kết nối. Host gửi kèm deviceId + deviceSecret đã lưu (nếu có) để giữ ID cố định. */
  | { t: 'hello'; role: Role; name: string; deviceId?: string; deviceSecret?: string; version: string }
  /** Gửi tin cho máy khác. `payload` là PeerMessage, server không đọc. */
  | { t: 'relay'; to: Address; payload: PeerMessage }
  /** Xin danh sách ICE server (STUN/TURN). Server lấy credential TURN tạm thời từ Cloudflare. */
  | { t: 'ice' }
  /** Hỏi một ID có đang online không (để hiện trạng thái ở danh sách "Gần đây"). */
  | { t: 'presence'; ids: string[] }
  /** Giữ kết nối và làm mới trạng thái online. */
  | { t: 'ping' };

export type ServerToClient =
  /** Trả lời 'hello'. Host nhận ID 9 số; nếu là máy mới thì nhận thêm deviceSecret để lưu lại. */
  | { t: 'welcome'; address: Address; deviceId?: string; deviceSecret?: string }
  /** Tin từ máy khác chuyển tới. */
  | { t: 'relay'; from: Address; payload: PeerMessage }
  /** Không gửi được tin vì máy đích không online. */
  | { t: 'undeliverable'; to: Address }
  | { t: 'ice'; iceServers: IceServerConfig[] }
  | { t: 'presence'; online: Record<string, boolean> }
  | { t: 'pong' }
  | { t: 'error'; code: ServerErrorCode; message: string };

export type ServerErrorCode =
  | 'bad_request'
  | 'bad_device_secret'
  | 'rate_limited'
  | 'not_hello'
  | 'internal';

// ---------------------------------------------------------------------------
// 2. Host <-> Viewer (đi qua server, server không đọc)
// ---------------------------------------------------------------------------

/** Quyền Host cho phép trong phiên. */
export interface Permissions {
  input: boolean;
  clipboard: boolean;
  files: boolean;
}

export type PeerMessage =
  /** Viewer -> Host: xin kết nối. */
  | { k: 'connect-request'; name: string; viewOnly: boolean }
  /**
   * Host -> Viewer: thử thách. Viewer phải trả lời HMAC-SHA256(mật khẩu, nonce),
   * nhờ vậy mật khẩu không bao giờ đi qua mạng.
   */
  | { k: 'challenge'; nonce: string }
  /** Viewer -> Host: bằng chứng biết mật khẩu (hex). */
  | { k: 'auth'; proof: string }
  /** Host -> Viewer: từ chối (sai mật khẩu, bị khóa do sai nhiều lần, người dùng bấm Từ chối, hết giờ...). */
  | { k: 'rejected'; reason: RejectReason; retryAfterSec?: number }
  /** Host -> Viewer: đã chấp nhận, sắp gửi offer WebRTC. */
  | { k: 'accepted'; permissions: Permissions; hostName: string }
  /** Trao đổi SDP và ICE candidate của WebRTC. */
  | { k: 'sdp'; description: { type: 'offer' | 'answer'; sdp: string } }
  | { k: 'candidate'; candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } }
  /** Một trong hai bên kết thúc phiên. */
  | { k: 'bye' };

export type RejectReason = 'wrong_password' | 'locked' | 'declined' | 'timeout' | 'busy' | 'disabled';

// ---------------------------------------------------------------------------
// 3. Lệnh chuột/phím qua DataChannel "input"
// ---------------------------------------------------------------------------

/** Nút chuột: 0 trái, 1 giữa, 2 phải (giống MouseEvent.button). */
export type MouseButton = 0 | 1 | 2;

/**
 * Tọa độ x, y luôn chuẩn hóa về 0..1 theo khung hình video.
 * Host tự nhân với độ phân giải thật (có tính DPI) của màn hình đang chia sẻ.
 */
export type InputEvent =
  | { t: 'mm'; x: number; y: number }
  | { t: 'md'; b: MouseButton; x: number; y: number }
  | { t: 'mu'; b: MouseButton; x: number; y: number }
  /** Cuộn: dy > 0 là cuộn xuống (giống WheelEvent.deltaY). */
  | { t: 'wh'; dx: number; dy: number }
  /** Phím vật lý theo KeyboardEvent.code, ví dụ "KeyA", "ControlLeft". */
  | { t: 'kd'; code: string }
  | { t: 'ku'; code: string }
  /** Gõ cả chuỗi (dùng cho bàn phím điện thoại, tiếng Việt có dấu). */
  | { t: 'text'; text: string }
  /** Tổ hợp phím, ví dụ ["ControlLeft", "KeyC"]. Host nhấn lần lượt rồi nhả ngược lại. */
  | { t: 'combo'; codes: string[] };

/** Một màn hình của máy Host. */
export interface ScreenDesc {
  id: string;
  label: string;
  width: number;
  height: number;
  primary: boolean;
}

/**
 * Tin nhắn qua DataChannel "control" (hai chiều, có thứ tự).
 * Mũi tên ghi rõ chiều gửi; bên nhận bỏ qua tin không đúng chiều.
 */
export type ControlMessage =
  /** Host -> Viewer: kích thước màn hình đang chia sẻ (pixel vật lý). */
  | { t: 'screen'; width: number; height: number; scale: number }
  /** Host -> Viewer: danh sách màn hình và màn hình đang chia sẻ. */
  | { t: 'screens'; screens: ScreenDesc[]; currentId: string }
  /** Viewer -> Host: xin đổi sang màn hình khác. */
  | { t: 'select-screen'; id: string }
  /** Host -> Viewer: Host bấm Tạm dừng / Tiếp tục. */
  | { t: 'paused'; paused: boolean }
  /** Hai chiều: nội dung clipboard dạng chữ (chỉ khi quyền clipboard được cấp). */
  | { t: 'clipboard'; text: string }
  /** Hai chiều: tin nhắn chat. */
  | { t: 'chat'; text: string; at: number }
  /** Host -> Viewer: kết quả nhận file. */
  | { t: 'file-result'; id: string; ok: boolean; savedAs?: string; message?: string };

/**
 * Truyền file (Viewer -> Host): mỗi file một DataChannel tên "file:<id>".
 *  1. Tin văn bản FileMeta.
 *  2. Các khối nhị phân (ArrayBuffer), mỗi khối tối đa FILE_CHUNK_BYTES.
 *  3. Tin văn bản FileEnd kèm CRC32 của toàn bộ nội dung để bên nhận kiểm tra.
 * Host trả kết quả qua kênh control: { t: 'file-result' }.
 */
export interface FileMeta {
  t: 'meta';
  name: string;
  size: number;
  mime: string;
}
export interface FileEnd {
  t: 'end';
  crc32: number;
}
