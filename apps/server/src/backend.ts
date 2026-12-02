/**
 * Nơi lưu trạng thái dùng chung.
 *
 * Trên Vercel, mỗi kết nối WebSocket có thể rơi vào một function instance khác nhau,
 * nên Host và Viewer không "nhìn thấy" nhau trong bộ nhớ. Vì vậy:
 *  - Danh sách thiết bị và trạng thái online lưu trong Redis.
 *  - Tin nhắn giữa hai máy đi qua Redis pub/sub, mỗi địa chỉ là một kênh.
 *
 * Khi chạy local không có REDIS_URL, dùng MemoryBackend (chỉ đúng với 1 tiến trình).
 */
import { EventEmitter } from 'node:events';
import Redis from 'ioredis';

export interface Backend {
  /** Đăng ký ID mới. Trả về false nếu ID đã tồn tại. */
  registerDevice(id: string, secretHash: string): Promise<boolean>;
  getDeviceSecretHash(id: string): Promise<string | null>;
  markOnline(id: string, ttlSec: number): Promise<void>;
  areOnline(ids: string[]): Promise<Record<string, boolean>>;
  /** Nhận tin gửi tới `address`. Trả về hàm hủy đăng ký. */
  subscribe(address: string, onMessage: (raw: string) => void): Promise<() => Promise<void>>;
  /** Gửi tin tới `address`. Trả về số nơi nhận được (0 = không ai online). */
  publish(address: string, raw: string): Promise<number>;
}

const channel = (address: string) => `rd:msg:${address}`;
const deviceKey = (id: string) => `rd:device:${id}`;
const presenceKey = (id: string) => `rd:online:${id}`;

export class MemoryBackend implements Backend {
  private devices = new Map<string, string>();
  private online = new Map<string, number>();
  private bus = new EventEmitter();

  constructor() {
    this.bus.setMaxListeners(0);
  }

  async registerDevice(id: string, secretHash: string) {
    if (this.devices.has(id)) return false;
    this.devices.set(id, secretHash);
    return true;
  }

  async getDeviceSecretHash(id: string) {
    return this.devices.get(id) ?? null;
  }

  async markOnline(id: string, ttlSec: number) {
    this.online.set(id, Date.now() + ttlSec * 1000);
  }

  async areOnline(ids: string[]) {
    const now = Date.now();
    return Object.fromEntries(ids.map((id) => [id, (this.online.get(id) ?? 0) > now]));
  }

  async subscribe(address: string, onMessage: (raw: string) => void) {
    this.bus.on(channel(address), onMessage);
    return async () => {
      this.bus.off(channel(address), onMessage);
    };
  }

  async publish(address: string, raw: string) {
    const name = channel(address);
    const count = this.bus.listenerCount(name);
    this.bus.emit(name, raw);
    return count;
  }
}

export class RedisBackend implements Backend {
  private cmd: Redis;
  private sub: Redis;
  private handlers = new Map<string, Set<(raw: string) => void>>();

  constructor(url: string) {
    // Upstash dùng TLS (rediss://). maxRetriesPerRequest thấp để lỗi nhanh thay vì treo function.
    this.cmd = new Redis(url, { maxRetriesPerRequest: 2, enableAutoPipelining: true });
    this.sub = new Redis(url, { maxRetriesPerRequest: 2 });
    this.sub.on('message', (ch: string, raw: string) => {
      this.handlers.get(ch)?.forEach((fn) => fn(raw));
    });
  }

  async registerDevice(id: string, secretHash: string) {
    const res = await this.cmd.set(deviceKey(id), secretHash, 'NX');
    return res === 'OK';
  }

  async getDeviceSecretHash(id: string) {
    return this.cmd.get(deviceKey(id));
  }

  async markOnline(id: string, ttlSec: number) {
    await this.cmd.set(presenceKey(id), '1', 'EX', ttlSec);
  }

  async areOnline(ids: string[]) {
    if (ids.length === 0) return {};
    const values = await this.cmd.mget(...ids.map(presenceKey));
    return Object.fromEntries(ids.map((id, i) => [id, values[i] === '1']));
  }

  async subscribe(address: string, onMessage: (raw: string) => void) {
    const ch = channel(address);
    let set = this.handlers.get(ch);
    if (!set) {
      set = new Set();
      this.handlers.set(ch, set);
      await this.sub.subscribe(ch);
    }
    set.add(onMessage);
    return async () => {
      const current = this.handlers.get(ch);
      if (!current) return;
      current.delete(onMessage);
      if (current.size === 0) {
        this.handlers.delete(ch);
        await this.sub.unsubscribe(ch).catch(() => undefined);
      }
    };
  }

  async publish(address: string, raw: string) {
    return this.cmd.publish(channel(address), raw);
  }
}

let shared: Backend | null = null;

/** Một backend cho mỗi function instance (Fluid compute dùng lại instance cho nhiều kết nối). */
export function getBackend(): Backend {
  if (!shared) {
    const url = process.env.REDIS_URL;
    shared = url ? new RedisBackend(url) : new MemoryBackend();
    if (!url) console.warn('[remotedesk] REDIS_URL trống: dùng bộ nhớ trong, chỉ hợp khi chạy local.');
  }
  return shared;
}
