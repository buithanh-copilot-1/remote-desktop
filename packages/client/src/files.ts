import type { FileEnd, FileMeta } from '@remotedesk/protocol';
import { Crc32 } from './crc32';

/** Kích thước một khối gửi qua DataChannel (an toàn cho mọi trình duyệt). */
export const FILE_CHUNK_BYTES = 16 * 1024;
/** Giới hạn một file: 4 GB. */
export const MAX_FILE_BYTES = 4 * 1024 ** 3;

const HIGH_WATER = 4 * 1024 * 1024;
const LOW_WATER = 1024 * 1024;
const READ_SLICE = 256 * 1024;
const SINK_BATCH = 256 * 1024;

export interface TransferInfo {
  id: string;
  name: string;
  size: number;
  done: number;
  direction: 'in' | 'out';
  state: 'active' | 'done' | 'error';
  savedAs?: string;
  message?: string;
}

/** Nơi Host ghi file nhận được (Electron: main process ghi vào Downloads/RemoteDesk). */
export interface FileSink {
  begin(id: string, name: string, size: number): Promise<{ ok: true; savedAs: string } | { ok: false; message: string }>;
  write(id: string, data: Uint8Array): Promise<void>;
  end(id: string): Promise<void>;
  abort(id: string): Promise<void>;
}

export function newTransferId() {
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function waitOpen(ch: RTCDataChannel) {
  if (ch.readyState === 'open') return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    ch.onopen = () => resolve();
    ch.onclose = () => reject(new Error('Kênh truyền file bị đóng'));
  });
}

function waitDrain(ch: RTCDataChannel) {
  if (ch.bufferedAmount < HIGH_WATER) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    ch.bufferedAmountLowThreshold = LOW_WATER;
    ch.onbufferedamountlow = () => {
      ch.onbufferedamountlow = null;
      resolve();
    };
    ch.onclose = () => reject(new Error('Kênh truyền file bị đóng'));
  });
}

/**
 * Gửi một file qua kênh "file:<id>". Đọc file theo từng lát 256 KB để không nạp cả file vào RAM,
 * chờ bộ đệm vơi bớt (backpressure) để không làm nghẽn kết nối.
 */
export async function sendFileOverChannel(
  pc: RTCPeerConnection,
  id: string,
  file: File,
  onProgress: (sent: number) => void,
) {
  const ch = pc.createDataChannel(`file:${id}`, { ordered: true });
  ch.binaryType = 'arraybuffer';
  await waitOpen(ch);

  const meta: FileMeta = { t: 'meta', name: file.name, size: file.size, mime: file.type || 'application/octet-stream' };
  ch.send(JSON.stringify(meta));

  const crc = new Crc32();
  let sent = 0;
  for (let offset = 0; offset < file.size; offset += READ_SLICE) {
    const slice = new Uint8Array(await file.slice(offset, offset + READ_SLICE).arrayBuffer());
    crc.update(slice);
    for (let i = 0; i < slice.length; i += FILE_CHUNK_BYTES) {
      await waitDrain(ch);
      if (ch.readyState !== 'open') throw new Error('Kênh truyền file bị đóng');
      const chunk = slice.subarray(i, i + FILE_CHUNK_BYTES);
      ch.send(chunk);
      sent += chunk.length;
    }
    onProgress(sent);
  }

  const end: FileEnd = { t: 'end', crc32: crc.digest() };
  ch.send(JSON.stringify(end));
  return ch;
}

/**
 * Nhận file trên máy Host. Các tin được xử lý tuần tự (chuỗi promise) để ghi đúng thứ tự,
 * kể cả khi việc mở file trên đĩa còn đang chạy lúc khối dữ liệu đầu tiên tới.
 */
export function receiveFileFromChannel(
  ch: RTCDataChannel,
  sink: FileSink,
  onUpdate: (info: TransferInfo) => void,
  onResult: (result: { id: string; ok: boolean; savedAs?: string; message?: string }) => void,
) {
  const id = ch.label.slice('file:'.length);
  ch.binaryType = 'arraybuffer';
  let info: TransferInfo | null = null;
  let crc = new Crc32();
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let failed = false;
  let finished = false;
  let chain: Promise<void> = Promise.resolve();

  const fail = async (message: string) => {
    if (failed || finished) return;
    failed = true;
    if (info) {
      info = { ...info, state: 'error', message };
      onUpdate(info);
      await sink.abort(id).catch(() => undefined);
    }
    onResult({ id, ok: false, message });
    ch.close();
  };

  const flush = async () => {
    if (!pendingBytes) return;
    const merged = new Uint8Array(pendingBytes);
    let at = 0;
    for (const p of pending) {
      merged.set(p, at);
      at += p.length;
    }
    pending = [];
    pendingBytes = 0;
    await sink.write(id, merged);
  };

  const handle = async (data: string | ArrayBuffer) => {
    if (failed || finished) return;
    if (typeof data === 'string') {
      const msg = JSON.parse(data) as FileMeta | FileEnd;
      if (msg.t === 'meta') {
        if (info) return fail('Tin meta lặp lại');
        if (typeof msg.name !== 'string' || typeof msg.size !== 'number' || msg.size < 0) return fail('Thông tin file không hợp lệ');
        if (msg.size > MAX_FILE_BYTES) return fail('File lớn hơn 4 GB');
        const opened = await sink.begin(id, msg.name, msg.size);
        if (!opened.ok) return fail(opened.message);
        info = { id, name: msg.name, size: msg.size, done: 0, direction: 'in', state: 'active', savedAs: opened.savedAs };
        crc = new Crc32();
        onUpdate(info);
        return;
      }
      if (msg.t === 'end') {
        if (!info) return fail('Thiếu thông tin file');
        await flush();
        if (info.done !== info.size) return fail(`Thiếu dữ liệu (${info.done}/${info.size} byte)`);
        if (crc.digest() !== msg.crc32) return fail('Checksum không khớp, file có thể bị hỏng');
        await sink.end(id);
        finished = true;
        info = { ...info, state: 'done' };
        onUpdate(info);
        onResult({ id, ok: true, savedAs: info.savedAs });
        return;
      }
      return;
    }
    if (!info) return fail('Nhận dữ liệu trước thông tin file');
    const chunk = new Uint8Array(data);
    if (info.done + chunk.length > info.size) return fail('Dữ liệu vượt quá kích thước đã báo');
    crc.update(chunk);
    pending.push(chunk);
    pendingBytes += chunk.length;
    info = { ...info, done: info.done + chunk.length };
    if (pendingBytes >= SINK_BATCH) {
      await flush();
      onUpdate(info);
    }
  };

  ch.onmessage = (ev) => {
    chain = chain.then(() => handle(ev.data)).catch((err) => fail(String(err?.message ?? err)));
  };
  ch.onclose = () => {
    chain = chain.then(() => {
      if (!finished && !failed && info) return fail('Kết nối bị ngắt khi đang nhận file');
    });
  };
}
