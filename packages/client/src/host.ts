import type { Address, ControlMessage, InputEvent, PeerMessage, Permissions, ScreenDesc } from '@remotedesk/protocol';
import { generatePassword, hmacHex, randomNonce, safeEqual } from './auth';
import { Emitter } from './emitter';
import { receiveFileFromChannel, type FileSink, type TransferInfo } from './files';
import type { SignalingClient } from './signaling';

export interface ChatMessage {
  from: 'me' | 'peer';
  text: string;
  at: number;
}

export interface IncomingRequest {
  from: Address;
  name: string;
  viewOnly: boolean;
}

export interface ScreenInfo {
  width: number;
  height: number;
  scale: number;
}

export interface HostOptions {
  signaling: SignalingClient;
  hostName: string;
  /** Lấy luồng video màn hình (Electron: getDisplayMedia, main process tự chọn màn hình). */
  getScreenStream: () => Promise<MediaStream>;
  getScreenInfo: () => Promise<ScreenInfo>;
  /** Hỏi người dùng có chấp nhận không. Trả về quyền được cấp, hoặc null nếu từ chối. */
  askUser: (req: IncomingRequest) => Promise<Permissions | null>;
  /** Thực thi lệnh chuột/phím trên máy (Electron main process). */
  onInput: (evt: InputEvent) => void;
  /** Danh sách màn hình và màn hình đang chia sẻ. Không có thì chỉ chia sẻ màn hình chính. */
  listScreens?: () => Promise<{ screens: ScreenDesc[]; currentId: string }>;
  /** Đổi màn hình chia sẻ, trả về luồng video mới. */
  selectScreen?: (id: string) => Promise<MediaStream>;
  /** Viewer gửi clipboard sang: ghi vào clipboard của máy này. */
  onClipboard?: (text: string) => void;
  /** Nơi ghi file nhận được. Không có thì từ chối mọi file. */
  fileSink?: FileSink;
}

export interface HostStats {
  rttMs: number | null;
  fps: number | null;
  mbps: number | null;
  width: number | null;
  height: number | null;
  relayed: boolean;
  /** Vì sao bộ mã hóa hạ chất lượng: 'none' | 'cpu' | 'bandwidth' | 'other'. */
  limitedBy: string | null;
  bytes: number;
  at: number;
}

export interface ActiveSession {
  peer: Address;
  name: string;
  permissions: Permissions;
  startedAt: number;
}

type Events = {
  password: [string];
  enabled: [boolean];
  session: [ActiveSession | null];
  paused: [boolean];
  chat: [ChatMessage];
  transfer: [TransferInfo];
};

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;
const ASK_TIMEOUT_MS = 30_000;
const PENDING_TTL_MS = 60_000;

interface Pending {
  nonce: string;
  name: string;
  viewOnly: boolean;
  expires: number;
}

/**
 * Phía máy được điều khiển.
 * Luồng: connect-request -> challenge -> auth -> hỏi người dùng -> accepted -> WebRTC offer.
 */
/** Giữ 60 FPS, giới hạn băng thông; khi mạng yếu thì hạ độ phân giải chứ không hạ FPS. */
function tuneVideoSender(sender: RTCRtpSender) {
  const params = sender.getParameters();
  if (!params.encodings?.length) params.encodings = [{}];
  params.encodings[0].maxFramerate = 60;
  params.encodings[0].maxBitrate = 10_000_000;
  (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = 'maintain-framerate';
  sender.setParameters(params).catch(() => undefined);
}

export class HostController extends Emitter<Events> {
  password = generatePassword();
  enabled = true;
  paused = false;
  session: ActiveSession | null = null;

  private pending = new Map<Address, Pending>();
  private failures = 0;
  private lockedUntil = 0;
  private asking = false;
  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private control: RTCDataChannel | null = null;

  constructor(private opts: HostOptions) {
    super();
    opts.signaling.on('relay', (from, msg) => {
      this.handle(from, msg).catch((err) => console.error('[remotedesk] host:', err));
    });
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    this.emit('enabled', enabled);
  }

  regeneratePassword() {
    this.password = generatePassword();
    this.emit('password', this.password);
  }

  /** Gửi tin nhắn chat cho người đang điều khiển. */
  sendChat(text: string) {
    const msg = text.trim().slice(0, 2000);
    if (!msg || !this.session) return;
    const at = Date.now();
    this.sendControl({ t: 'chat', text: msg, at });
    this.emit('chat', { from: 'me', text: msg, at });
  }

  /** Clipboard của máy này thay đổi: gửi sang Viewer nếu được phép. */
  sendClipboard(text: string) {
    if (!this.session?.permissions.clipboard || !text) return;
    this.sendControl({ t: 'clipboard', text: text.slice(0, 100_000) });
  }

  /** Tạm dừng nhận chuột/phím (video vẫn chạy). */
  setPaused(paused: boolean) {
    this.paused = paused;
    this.emit('paused', paused);
    this.sendControl({ t: 'paused', paused });
  }

  /** Thống kê video đang gửi đi. `prev` là lần đọc trước, dùng để tính Mbps. */
  async getStats(prev?: { bytes: number; at: number }): Promise<HostStats> {
    const out: HostStats = { rttMs: null, fps: null, mbps: null, width: null, height: null, relayed: false, limitedBy: null, bytes: 0, at: Date.now() };
    if (!this.pc) return out;
    const report = await this.pc.getStats();
    let pairId: string | undefined;
    report.forEach((x) => {
      if (x.type === 'transport' && x.selectedCandidatePairId) pairId = x.selectedCandidatePairId;
    });
    report.forEach((x) => {
      if (x.type === 'candidate-pair' && (x.id === pairId || (!pairId && x.nominated))) {
        if (typeof x.currentRoundTripTime === 'number') out.rttMs = Math.round(x.currentRoundTripTime * 1000);
        out.relayed = report.get(x.localCandidateId)?.candidateType === 'relay' || report.get(x.remoteCandidateId)?.candidateType === 'relay';
      }
      if (x.type === 'outbound-rtp' && x.kind === 'video') {
        if (typeof x.framesPerSecond === 'number') out.fps = Math.round(x.framesPerSecond);
        out.width = x.frameWidth ?? null;
        out.height = x.frameHeight ?? null;
        out.bytes = x.bytesSent ?? 0;
        out.limitedBy = x.qualityLimitationReason ?? null;
      }
    });
    if (prev && out.at > prev.at) out.mbps = ((out.bytes - prev.bytes) * 8) / (out.at - prev.at) / 1000;
    return out;
  }

  endSession(notifyPeer = true) {
    if (!this.session && !this.pc) return;
    if (notifyPeer && this.session) this.opts.signaling.relay(this.session.peer, { k: 'bye' });
    this.pc?.close();
    this.pc = null;
    this.control = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.session = null;
    this.paused = false;
    this.emit('session', null);
    // Kế hoạch: đổi mật khẩu sau mỗi phiên.
    this.regeneratePassword();
  }

  private reply(to: Address, msg: PeerMessage) {
    this.opts.signaling.relay(to, msg);
  }

  private async handle(from: Address, msg: PeerMessage) {
    switch (msg.k) {
      case 'connect-request':
        return this.onConnectRequest(from, msg.name, msg.viewOnly);
      case 'auth':
        return this.onAuth(from, msg.proof);
      case 'sdp':
        if (this.session?.peer === from && this.pc && msg.description.type === 'answer') {
          await this.pc.setRemoteDescription(msg.description);
        }
        return;
      case 'candidate':
        if (this.session?.peer === from && this.pc) {
          await this.pc.addIceCandidate(msg.candidate).catch(() => undefined);
        }
        return;
      case 'bye':
        if (this.session?.peer === from) this.endSession(false);
        return;
      default:
        return;
    }
  }

  private onConnectRequest(from: Address, name: string, viewOnly: boolean) {
    if (!this.enabled) return this.reply(from, { k: 'rejected', reason: 'disabled' });
    if (this.session || this.asking) return this.reply(from, { k: 'rejected', reason: 'busy' });
    const now = Date.now();
    if (now < this.lockedUntil) {
      return this.reply(from, {
        k: 'rejected',
        reason: 'locked',
        retryAfterSec: Math.ceil((this.lockedUntil - now) / 1000),
      });
    }
    for (const [addr, p] of this.pending) if (p.expires < now) this.pending.delete(addr);
    const nonce = randomNonce();
    this.pending.set(from, {
      nonce,
      name: String(name).slice(0, 64),
      viewOnly: Boolean(viewOnly),
      expires: now + PENDING_TTL_MS,
    });
    this.reply(from, { k: 'challenge', nonce });
  }

  private async onAuth(from: Address, proof: string) {
    const p = this.pending.get(from);
    this.pending.delete(from);
    if (!p || p.expires < Date.now()) return this.reply(from, { k: 'rejected', reason: 'timeout' });

    const expected = await hmacHex(this.password, p.nonce);
    if (typeof proof !== 'string' || !safeEqual(proof, expected)) {
      this.failures += 1;
      if (this.failures >= MAX_FAILURES) {
        this.failures = 0;
        this.lockedUntil = Date.now() + LOCK_MS;
        return this.reply(from, { k: 'rejected', reason: 'locked', retryAfterSec: LOCK_MS / 1000 });
      }
      return this.reply(from, { k: 'rejected', reason: 'wrong_password' });
    }
    this.failures = 0;

    // Bắt buộc hỏi người dùng trên máy Host (kế hoạch: mục Bảo mật).
    this.asking = true;
    let permissions: Permissions | null;
    try {
      permissions = await Promise.race([
        this.opts.askUser({ from, name: p.name, viewOnly: p.viewOnly }),
        new Promise<null>((r) => setTimeout(() => r(null), ASK_TIMEOUT_MS)),
      ]);
    } finally {
      this.asking = false;
    }
    if (!permissions) return this.reply(from, { k: 'rejected', reason: 'declined' });
    if (p.viewOnly) permissions = { ...permissions, input: false };

    await this.startSession(from, p.name, permissions);
  }

  private async startSession(peer: Address, name: string, permissions: Permissions) {
    const { signaling } = this.opts;
    this.session = { peer, name, permissions, startedAt: Date.now() };
    this.reply(peer, { k: 'accepted', permissions, hostName: this.opts.hostName });
    this.emit('session', this.session);

    try {
      const iceServers = await signaling.getIceServers();
      const pc = new RTCPeerConnection({ iceServers });
      this.pc = pc;

      const stream = await this.opts.getScreenStream();
      this.stream = stream;
      for (const track of stream.getVideoTracks()) {
        // Ưu tiên độ mượt: 'detail' làm FPS tụt khi màn hình chuyển động, con trỏ bị lag và để lại vết.
        track.contentHint = 'motion';
        const sender = pc.addTrack(track, stream);
        tuneVideoSender(sender);
      }

      const input = pc.createDataChannel('input', { ordered: true });
      input.onmessage = (ev) => {
        if (!this.session?.permissions.input || this.paused) return;
        try {
          this.opts.onInput(validateInput(JSON.parse(ev.data)));
        } catch {
          /* bỏ qua tin sai định dạng */
        }
      };

      const control = pc.createDataChannel('control', { ordered: true });
      this.control = control;
      control.onopen = () => {
        this.announceScreens().catch(() => undefined);
      };
      control.onmessage = (ev) => {
        try {
          this.onControl(JSON.parse(ev.data) as ControlMessage).catch((err) =>
            console.error('[remotedesk] control:', err),
          );
        } catch {
          /* bỏ qua tin sai định dạng */
        }
      };

      // Viewer mở kênh "file:<id>" để gửi file.
      pc.ondatachannel = (ev) => {
        const ch = ev.channel;
        if (!ch.label.startsWith('file:') || !/^file:[a-f0-9]{16}$/.test(ch.label)) return ch.close();
        const id = ch.label.slice(5);
        if (!this.session?.permissions.files || !this.opts.fileSink) {
          this.sendControl({ t: 'file-result', id, ok: false, message: 'Máy kia không cho phép nhận file.' });
          return ch.close();
        }
        receiveFileFromChannel(
          ch,
          this.opts.fileSink,
          (info) => this.emit('transfer', info),
          (result) => {
            this.sendControl({ t: 'file-result', ...result });
            setTimeout(() => ch.close(), 1000);
          },
        );
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          const c = ev.candidate.toJSON();
          this.reply(peer, {
            k: 'candidate',
            candidate: { candidate: c.candidate ?? '', sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null },
          });
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (this.pc === pc) this.endSession();
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.reply(peer, { k: 'sdp', description: { type: 'offer', sdp: offer.sdp ?? '' } });
    } catch (err) {
      console.error('[remotedesk] không bắt đầu được phiên:', err);
      this.endSession();
    }
  }

  private async announceScreens() {
    const info = await this.opts.getScreenInfo();
    this.sendControl({ t: 'screen', ...info });
    if (this.opts.listScreens) this.sendControl({ t: 'screens', ...(await this.opts.listScreens()) });
  }

  private async onControl(msg: ControlMessage) {
    if (!this.session) return;
    switch (msg.t) {
      case 'chat':
        if (typeof msg.text === 'string' && msg.text.trim()) {
          this.emit('chat', { from: 'peer', text: msg.text.slice(0, 2000), at: Date.now() });
        }
        return;
      case 'clipboard':
        if (this.session.permissions.clipboard && typeof msg.text === 'string') {
          this.opts.onClipboard?.(msg.text.slice(0, 100_000));
        }
        return;
      case 'select-screen': {
        // Xem cũng là quyền tối thiểu nên ai đã được chấp nhận đều đổi được màn hình xem.
        if (!this.opts.selectScreen || !this.pc || typeof msg.id !== 'string') return;
        const next = await this.opts.selectScreen(msg.id);
        const track = next.getVideoTracks()[0];
        if (!track) return;
        track.contentHint = 'motion';
        const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
        await sender?.replaceTrack(track);
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = next;
        await this.announceScreens();
        return;
      }
      default:
        return; // Các tin còn lại chỉ đi chiều Host -> Viewer.
    }
  }

  private sendControl(msg: ControlMessage) {
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify(msg));
  }
}

/** Chỉ cho qua lệnh đúng định dạng; không bao giờ chạy lệnh tùy ý từ xa. */
function validateInput(raw: unknown): InputEvent {
  const e = raw as Record<string, unknown>;
  const num = (v: unknown, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('bad number');
    return Math.min(max, Math.max(min, v));
  };
  const button = (v: unknown) => {
    if (v !== 0 && v !== 1 && v !== 2) throw new Error('bad button');
    return v;
  };
  const code = (v: unknown) => {
    if (typeof v !== 'string' || !/^[A-Za-z0-9]{1,24}$/.test(v)) throw new Error('bad code');
    return v;
  };
  switch (e.t) {
    case 'mm':
      return { t: 'mm', x: num(e.x, 0, 1), y: num(e.y, 0, 1) };
    case 'md':
    case 'mu':
      return { t: e.t, b: button(e.b), x: num(e.x, 0, 1), y: num(e.y, 0, 1) };
    case 'wh':
      return { t: 'wh', dx: num(e.dx, -5000, 5000), dy: num(e.dy, -5000, 5000) };
    case 'kd':
    case 'ku':
      return { t: e.t, code: code(e.code) };
    case 'text':
      if (typeof e.text !== 'string') throw new Error('bad text');
      return { t: 'text', text: e.text.slice(0, 500) };
    case 'combo':
      if (!Array.isArray(e.codes) || e.codes.length === 0 || e.codes.length > 5) throw new Error('bad combo');
      return { t: 'combo', codes: e.codes.map(code) };
    default:
      throw new Error('unknown input');
  }
}
