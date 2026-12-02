import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Address, ClientToServer, ServerErrorCode, ServerToClient } from '@remotedesk/protocol';
import { getBackend, type Backend } from './backend';
import { getIceServers } from './ice';

/** Làm mới trạng thái online tối đa 2 phút/lần, hết hạn sau 5 phút (tiết kiệm lệnh Redis). */
const PRESENCE_REFRESH_MS = 2 * 60 * 1000;
const PRESENCE_TTL_SEC = 5 * 60;
/** Giới hạn tin nhắn: tối đa 60 tin dồn dập, hồi lại 20 tin/giây. */
const RATE_BURST = 60;
const RATE_PER_SEC = 20;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const HELLO_TIMEOUT_MS = 10_000;

const ADDRESS_RE = /^(dev:\d{9}|tmp:[a-z0-9]{16})$/;
const DEVICE_ID_RE = /^\d{9}$/;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function sameHash(a: string, b: string) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

function newDeviceId() {
  // 9 chữ số, không bắt đầu bằng 0 để dễ đọc.
  return String(randomInt(100_000_000, 1_000_000_000));
}

function send(ws: WebSocket, msg: ServerToClient) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function fail(ws: WebSocket, code: ServerErrorCode, message: string, close = false) {
  send(ws, { t: 'error', code, message });
  if (close) ws.close(4000, code);
}

class Connection {
  address: Address | null = null;
  deviceId: string | null = null;
  private unsubscribe: (() => Promise<void>) | null = null;
  private lastPresence = 0;
  private tokens = RATE_BURST;
  private lastRefill = Date.now();
  private helloTimer: NodeJS.Timeout;

  constructor(
    private ws: WebSocket,
    private backend: Backend,
  ) {
    this.helloTimer = setTimeout(() => fail(ws, 'not_hello', 'Chưa gửi hello', true), HELLO_TIMEOUT_MS);
    ws.on('message', (data, isBinary) => {
      if (isBinary) return fail(ws, 'bad_request', 'Chỉ nhận tin dạng văn bản');
      if (!this.takeToken()) return fail(ws, 'rate_limited', 'Gửi quá nhanh', true);
      let msg: ClientToServer;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return fail(ws, 'bad_request', 'JSON không hợp lệ');
      }
      this.handle(msg).catch((err) => {
        console.error('[remotedesk] lỗi xử lý tin nhắn', err);
        fail(ws, 'internal', 'Lỗi máy chủ');
      });
    });
    ws.on('close', () => this.cleanup());
    ws.on('error', () => this.cleanup());
  }

  private takeToken() {
    const now = Date.now();
    this.tokens = Math.min(RATE_BURST, this.tokens + ((now - this.lastRefill) / 1000) * RATE_PER_SEC);
    this.lastRefill = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  private async handle(msg: ClientToServer) {
    if (!msg || typeof msg !== 'object' || typeof (msg as { t?: unknown }).t !== 'string') {
      return fail(this.ws, 'bad_request', 'Thiếu trường t');
    }
    if (msg.t === 'hello') return this.hello(msg);
    if (!this.address) return fail(this.ws, 'not_hello', 'Phải gửi hello trước');

    switch (msg.t) {
      case 'ping':
        await this.refreshPresence();
        return send(this.ws, { t: 'pong' });
      case 'ice':
        return send(this.ws, { t: 'ice', iceServers: await getIceServers() });
      case 'presence': {
        const ids = Array.isArray(msg.ids) ? msg.ids.filter((id) => DEVICE_ID_RE.test(id)).slice(0, 50) : [];
        return send(this.ws, { t: 'presence', online: await this.backend.areOnline(ids) });
      }
      case 'relay': {
        if (typeof msg.to !== 'string' || !ADDRESS_RE.test(msg.to) || !msg.payload) {
          return fail(this.ws, 'bad_request', 'Tin relay không hợp lệ');
        }
        const out: ServerToClient = { t: 'relay', from: this.address, payload: msg.payload };
        const delivered = await this.backend.publish(msg.to, JSON.stringify(out));
        if (delivered === 0) send(this.ws, { t: 'undeliverable', to: msg.to });
        return;
      }
      default:
        return fail(this.ws, 'bad_request', 'Loại tin không hỗ trợ');
    }
  }

  private async hello(msg: Extract<ClientToServer, { t: 'hello' }>) {
    if (this.address) return fail(this.ws, 'bad_request', 'Đã hello rồi');
    clearTimeout(this.helloTimer);

    let address: Address;
    let issuedSecret: string | undefined;

    if (msg.role === 'host') {
      let id = msg.deviceId;
      if (id && msg.deviceSecret) {
        if (!DEVICE_ID_RE.test(id)) return fail(this.ws, 'bad_request', 'ID không hợp lệ', true);
        const stored = await this.backend.getDeviceSecretHash(id);
        if (stored === null) {
          // Redis bị xóa dữ liệu: đăng ký lại đúng ID cũ với secret cũ.
          await this.backend.registerDevice(id, sha256(msg.deviceSecret));
        } else if (!sameHash(stored, sha256(msg.deviceSecret))) {
          return fail(this.ws, 'bad_device_secret', 'Sai mã bí mật của thiết bị', true);
        }
      } else {
        issuedSecret = randomBytes(32).toString('hex');
        id = undefined;
        for (let i = 0; i < 10 && !id; i++) {
          const candidate = newDeviceId();
          if (await this.backend.registerDevice(candidate, sha256(issuedSecret))) id = candidate;
        }
        if (!id) return fail(this.ws, 'internal', 'Không cấp được ID', true);
      }
      this.deviceId = id;
      address = `dev:${id}`;
    } else {
      address = `tmp:${randomBytes(8).toString('hex')}`;
    }

    this.address = address;
    this.unsubscribe = await this.backend.subscribe(address, (raw) => {
      if (this.ws.readyState === this.ws.OPEN) this.ws.send(raw);
    });
    await this.refreshPresence(true);
    send(this.ws, {
      t: 'welcome',
      address,
      deviceId: this.deviceId ?? undefined,
      deviceSecret: issuedSecret,
    });
  }

  private async refreshPresence(force = false) {
    if (!this.deviceId) return;
    const now = Date.now();
    if (!force && now - this.lastPresence < PRESENCE_REFRESH_MS) return;
    this.lastPresence = now;
    await this.backend.markOnline(this.deviceId, PRESENCE_TTL_SEC);
  }

  private cleanup() {
    clearTimeout(this.helloTimer);
    const unsub = this.unsubscribe;
    this.unsubscribe = null;
    unsub?.().catch(() => undefined);
    // Không xóa trạng thái online ngay: Host thường kết nối lại sau vài giây (Vercel đóng WebSocket định kỳ).
  }
}

/** Tạo http.Server có WebSocket ở mọi đường dẫn (trên Vercel là /api/ws). */
export function createSignalingServer() {
  const server = http.createServer((_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('RemoteDesk signaling: hãy kết nối bằng WebSocket.');
  });
  const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD_BYTES });
  wss.on('connection', (ws) => new Connection(ws, getBackend()));
  return server;
}
