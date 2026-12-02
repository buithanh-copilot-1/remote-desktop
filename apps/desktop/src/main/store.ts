import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SessionLogEntry {
  /** 'in' = máy khác điều khiển máy này, 'out' = máy này điều khiển máy khác */
  direction: 'in' | 'out';
  peerName: string;
  peerId?: string;
  startedAt: number;
  endedAt: number;
}

export interface AppData {
  serverUrl: string;
  deviceId?: string;
  deviceSecret?: string;
  allowIncoming: boolean;
  log: SessionLogEntry[];
}

const DEFAULTS: AppData = {
  serverUrl: 'ws://localhost:8787',
  allowIncoming: true,
  log: [],
};

/** Lưu cấu hình vào %APPDATA%/RemoteDesk/data.json (đơn giản, không cần thư viện). */
class Store {
  private file = join(app.getPath('userData'), 'data.json');
  private data: AppData = { ...DEFAULTS };

  load() {
    try {
      if (existsSync(this.file)) this.data = { ...DEFAULTS, ...JSON.parse(readFileSync(this.file, 'utf8')) };
    } catch (err) {
      console.error('[remotedesk] không đọc được data.json, dùng mặc định', err);
    }
    return this.data;
  }

  get() {
    return this.data;
  }

  update(patch: Partial<AppData>) {
    this.data = { ...this.data, ...patch };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      console.error('[remotedesk] không ghi được data.json', err);
    }
    return this.data;
  }

  addLog(entry: SessionLogEntry) {
    this.update({ log: [entry, ...this.data.log].slice(0, 200) });
  }
}

export const store = new Store();
