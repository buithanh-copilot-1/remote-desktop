import type {
  Address,
  ControlMessage,
  InputEvent,
  PeerMessage,
  Permissions,
  RejectReason,
} from '@remotedesk/protocol';
import { hmacHex } from './auth';
import { Emitter } from './emitter';
import type { SignalingClient } from './signaling';

export type ViewerStatus =
  | { s: 'idle' }
  | { s: 'connecting' }
  | { s: 'waiting-accept' }
  | { s: 'negotiating'; hostName: string; permissions: Permissions }
  | { s: 'connected'; hostName: string; permissions: Permissions; relayed: boolean }
  | { s: 'error'; message: string }
  | { s: 'ended'; byHost: boolean };

export interface ConnectionStats {
  rttMs: number | null;
  fps: number | null;
  kbps: number | null;
  relayed: boolean;
}

type Events = {
  status: [ViewerStatus];
  stream: [MediaStream];
  control: [ControlMessage];
};

const REJECT_TEXT: Record<RejectReason, string> = {
  wrong_password: 'Sai mật khẩu.',
  locked: 'Máy kia đang tạm khóa do nhập sai nhiều lần. Thử lại sau.',
  declined: 'Người dùng máy kia đã từ chối.',
  timeout: 'Hết thời gian chờ, hãy thử lại.',
  busy: 'Máy kia đang trong một phiên khác.',
  disabled: 'Máy kia đang tắt chế độ cho phép kết nối.',
};

const CONNECT_TIMEOUT_MS = 60_000;

/** Phía người điều khiển: dùng chung cho app Windows và web điện thoại. */
export class ViewerController extends Emitter<Events> {
  status: ViewerStatus = { s: 'idle' };
  private host: Address | null = null;
  private password = '';
  private pc: RTCPeerConnection | null = null;
  private input: RTCDataChannel | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private offs: Array<() => void> = [];

  constructor(
    private signaling: SignalingClient,
    private name: string,
  ) {
    super();
  }

  async connect(deviceId: string, password: string, viewOnly = false) {
    this.disconnect(false);
    const id = deviceId.replace(/\D/g, '');
    if (id.length !== 9) return this.setStatus({ s: 'error', message: 'ID phải gồm 9 chữ số.' });
    if (!password.trim()) return this.setStatus({ s: 'error', message: 'Hãy nhập mật khẩu.' });
    if (!globalThis.crypto?.subtle) {
      return this.setStatus({ s: 'error', message: 'Trang phải được mở bằng HTTPS (hoặc localhost) mới kết nối được.' });
    }
    if (this.signaling.state !== 'online') {
      return this.setStatus({ s: 'error', message: 'Chưa kết nối được máy chủ, thử lại sau vài giây.' });
    }

    this.host = `dev:${id}`;
    this.password = password;
    this.offs.push(
      this.signaling.on('relay', (from, msg) => {
        if (from === this.host) this.handle(msg).catch((err) => this.fail(String(err)));
      }),
      this.signaling.on('undeliverable', (to) => {
        if (to === this.host && this.status.s !== 'connected') this.fail('Máy kia đang ngoại tuyến.');
      }),
    );
    this.timer = setTimeout(() => {
      if (this.status.s !== 'connected') this.fail('Hết thời gian chờ máy kia phản hồi.');
    }, CONNECT_TIMEOUT_MS);

    this.setStatus({ s: 'connecting' });
    this.signaling.relay(this.host, { k: 'connect-request', name: this.name, viewOnly });
  }

  disconnect(notify = true) {
    if (notify && this.host && this.status.s !== 'idle') this.signaling.relay(this.host, { k: 'bye' });
    this.cleanup();
    if (notify) this.setStatus({ s: 'ended', byHost: false });
  }

  sendInput(evt: InputEvent) {
    if (this.input?.readyState === 'open') this.input.send(JSON.stringify(evt));
  }

  get canControl() {
    return this.status.s === 'connected' && this.status.permissions.input;
  }

  /** Đọc thống kê WebRTC: độ trễ, FPS, tốc độ, đang đi thẳng hay qua TURN relay. */
  async getStats(prev?: { bytes: number; at: number }): Promise<ConnectionStats & { bytes: number; at: number }> {
    const out = { rttMs: null as number | null, fps: null as number | null, kbps: null as number | null, relayed: false, bytes: 0, at: Date.now() };
    if (!this.pc) return out;
    const report = await this.pc.getStats();
    let selectedPairId: string | undefined;
    report.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) selectedPairId = s.selectedCandidatePairId;
    });
    report.forEach((s) => {
      if (s.type === 'candidate-pair' && (s.id === selectedPairId || (!selectedPairId && s.nominated))) {
        if (typeof s.currentRoundTripTime === 'number') out.rttMs = Math.round(s.currentRoundTripTime * 1000);
        const local = report.get(s.localCandidateId);
        const remote = report.get(s.remoteCandidateId);
        out.relayed = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
      }
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        if (typeof s.framesPerSecond === 'number') out.fps = Math.round(s.framesPerSecond);
        out.bytes = s.bytesReceived ?? 0;
      }
    });
    if (prev && out.at > prev.at) out.kbps = Math.round(((out.bytes - prev.bytes) * 8) / (out.at - prev.at));
    return out;
  }

  private async handle(msg: PeerMessage) {
    const host = this.host!;
    switch (msg.k) {
      case 'challenge': {
        const proof = await hmacHex(this.password, msg.nonce);
        this.password = '';
        this.signaling.relay(host, { k: 'auth', proof });
        this.setStatus({ s: 'waiting-accept' });
        return;
      }
      case 'rejected':
        return this.fail(REJECT_TEXT[msg.reason] ?? 'Bị từ chối.');
      case 'accepted':
        this.setStatus({ s: 'negotiating', hostName: msg.hostName, permissions: msg.permissions });
        await this.preparePeer();
        return;
      case 'sdp':
        if (!this.pc || msg.description.type !== 'offer') return;
        await this.pc.setRemoteDescription(msg.description);
        {
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.signaling.relay(host, { k: 'sdp', description: { type: 'answer', sdp: answer.sdp ?? '' } });
        }
        return;
      case 'candidate':
        await this.pc?.addIceCandidate(msg.candidate).catch(() => undefined);
        return;
      case 'bye':
        this.cleanup();
        this.setStatus({ s: 'ended', byHost: true });
        return;
      default:
        return;
    }
  }

  private async preparePeer() {
    const host = this.host!;
    const iceServers = await this.signaling.getIceServers();
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.emit('stream', stream);
    };
    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      if (ch.label === 'input') this.input = ch;
      if (ch.label === 'control') {
        ch.onmessage = (m) => {
          try {
            this.emit('control', JSON.parse(m.data) as ControlMessage);
          } catch {
            /* bỏ qua */
          }
        };
      }
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        const c = ev.candidate.toJSON();
        this.signaling.relay(host, {
          k: 'candidate',
          candidate: { candidate: c.candidate ?? '', sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null },
        });
      }
    };
    pc.onconnectionstatechange = async () => {
      if (pc.connectionState === 'connected' && this.status.s === 'negotiating') {
        if (this.timer) clearTimeout(this.timer);
        const { hostName, permissions } = this.status;
        const stats = await this.getStats();
        this.setStatus({ s: 'connected', hostName, permissions, relayed: stats.relayed });
      }
      if (pc.connectionState === 'failed') this.fail('Mất kết nối với máy kia.');
    };
  }

  private fail(message: string) {
    this.cleanup();
    this.setStatus({ s: 'error', message });
  }

  private cleanup() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.offs.splice(0).forEach((off) => off());
    this.input = null;
    this.pc?.close();
    this.pc = null;
    this.host = null;
    this.password = '';
  }

  private setStatus(status: ViewerStatus) {
    this.status = status;
    this.emit('status', status);
  }
}
