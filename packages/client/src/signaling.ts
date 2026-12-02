import type {
  Address,
  ClientToServer,
  IceServerConfig,
  PeerMessage,
  Role,
  ServerToClient,
} from '@remotedesk/protocol';
import { Emitter } from './emitter';

export type SignalingState = 'connecting' | 'online' | 'offline';

export interface DeviceCredentials {
  deviceId: string;
  deviceSecret: string;
}

export interface SignalingOptions {
  /** Ví dụ wss://remotedesk-server.vercel.app/api/ws hoặc ws://localhost:8787 */
  url: string;
  role: Role;
  name: string;
  /** Host: ID và mã bí mật đã lưu từ lần trước (nếu có). */
  credentials?: DeviceCredentials | null;
}

type Events = {
  state: [SignalingState];
  /** Host được cấp ID mới lần đầu: hãy lưu lại để lần sau giữ nguyên ID. */
  credentials: [DeviceCredentials];
  welcome: [Address];
  relay: [Address, PeerMessage];
  undeliverable: [Address];
  error: [string, string];
};

const PING_MS = 30_000;
const MAX_BACKOFF_MS = 30_000;
const VERSION = '1';

/**
 * Kết nối tới signaling server và tự kết nối lại.
 *
 * Vercel đóng WebSocket khi function hết thời gian tối đa (mặc định 5 phút), nên việc
 * kết nối lại là chuyện bình thường, không phải lỗi. Host giữ nguyên ID nhờ deviceSecret.
 */
export class SignalingClient extends Emitter<Events> {
  private ws: WebSocket | null = null;
  private backoff = 1000;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private pendingIce: Array<(servers: IceServerConfig[]) => void> = [];
  private pendingPresence: Array<(online: Record<string, boolean>) => void> = [];
  private iceCache: { servers: IceServerConfig[]; at: number } | null = null;

  state: SignalingState = 'offline';
  address: Address | null = null;

  constructor(private opts: SignalingOptions) {
    super();
  }

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close(1000, 'stop');
    this.setState('offline');
  }

  get deviceId() {
    return this.opts.credentials?.deviceId ?? null;
  }

  relay(to: Address, payload: PeerMessage) {
    return this.send({ t: 'relay', to, payload });
  }

  /** ICE server (STUN/TURN). Cache 10 phút để mỗi phiên không phải hỏi lại. */
  async getIceServers(): Promise<IceServerConfig[]> {
    if (this.iceCache && Date.now() - this.iceCache.at < 10 * 60_000) return this.iceCache.servers;
    const servers = await new Promise<IceServerConfig[]>((resolve) => {
      this.pendingIce.push(resolve);
      if (!this.send({ t: 'ice' })) {
        this.pendingIce.pop();
        resolve([{ urls: ['stun:stun.cloudflare.com:3478'] }]);
      }
      setTimeout(() => resolve([{ urls: ['stun:stun.cloudflare.com:3478'] }]), 5000);
    });
    this.iceCache = { servers, at: Date.now() };
    return servers;
  }

  async getPresence(ids: string[]): Promise<Record<string, boolean>> {
    return new Promise((resolve) => {
      this.pendingPresence.push(resolve);
      if (!this.send({ t: 'presence', ids })) {
        this.pendingPresence.pop();
        resolve({});
      }
    });
  }

  private send(msg: ClientToServer) {
    // 'hello' được gửi thẳng trong onopen; mọi tin khác phải chờ server trả 'welcome'.
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.address) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private setState(state: SignalingState) {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  private open() {
    if (this.stopped) return;
    this.setState('connecting');
    const ws = new WebSocket(this.opts.url);
    this.ws = ws;

    ws.onopen = () => {
      const creds = this.opts.credentials;
      ws.send(
        JSON.stringify({
          t: 'hello',
          role: this.opts.role,
          name: this.opts.name,
          deviceId: creds?.deviceId,
          deviceSecret: creds?.deviceSecret,
          version: VERSION,
        } satisfies ClientToServer),
      );
    };

    ws.onmessage = (ev) => {
      let msg: ServerToClient;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
      } catch {
        return;
      }
      this.handle(msg);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.address = null;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.setState(this.stopped ? 'offline' : 'connecting');
      if (this.stopped) return;
      // Kết nối lại có backoff: 1s, 2s, 4s... tối đa 30s.
      const delay = this.backoff;
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
      this.reconnectTimer = setTimeout(() => this.open(), delay);
    };

    ws.onerror = () => {
      /* onclose sẽ chạy ngay sau */
    };
  }

  private handle(msg: ServerToClient) {
    switch (msg.t) {
      case 'welcome':
        this.address = msg.address;
        this.backoff = 1000;
        if (msg.deviceId && msg.deviceSecret) {
          this.opts.credentials = { deviceId: msg.deviceId, deviceSecret: msg.deviceSecret };
          this.emit('credentials', this.opts.credentials);
        }
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => this.send({ t: 'ping' }), PING_MS);
        this.setState('online');
        this.emit('welcome', msg.address);
        return;
      case 'relay':
        this.emit('relay', msg.from, msg.payload);
        return;
      case 'undeliverable':
        this.emit('undeliverable', msg.to);
        return;
      case 'ice':
        this.pendingIce.splice(0).forEach((fn) => fn(msg.iceServers));
        return;
      case 'presence':
        this.pendingPresence.shift()?.(msg.online);
        return;
      case 'error':
        if (msg.code === 'bad_device_secret') {
          // ID đã lưu không còn hợp lệ: xin ID mới ở lần kết nối sau.
          this.opts.credentials = null;
        }
        this.emit('error', msg.code, msg.message);
        return;
      case 'pong':
        return;
    }
  }
}
