/**
 * Ghi file nhận từ máy điều khiển vào thư mục Downloads/RemoteDesk.
 * Tên file được làm sạch (chặn "..", ký tự cấm của Windows, tên thiết bị đặc biệt)
 * nên không thể ghi ra ngoài thư mục này.
 */
import { app, shell } from 'electron';
import { createWriteStream, existsSync, mkdirSync, rmSync, type WriteStream } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';

const MAX_BYTES = 4 * 1024 ** 3;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

interface OpenFile {
  path: string;
  stream: WriteStream;
  size: number;
  written: number;
}

const open = new Map<string, OpenFile>();

export function downloadDir() {
  return join(app.getPath('downloads'), 'RemoteDesk');
}

export function sanitizeFileName(raw: string) {
  let name = basename(String(raw).replace(/\\/g, '/'));
  name = name.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!name || name === '.' || name === '..') name = 'file';
  const ext = extname(name);
  let stem = name.slice(0, name.length - ext.length);
  if (RESERVED.test(stem)) stem = `_${stem}`;
  return `${stem.slice(0, 150)}${ext.slice(0, 20)}`;
}

function uniquePath(dir: string, name: string) {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = join(dir, name);
  for (let i = 1; existsSync(candidate); i++) candidate = join(dir, `${stem} (${i})${ext}`);
  return candidate;
}

export function beginFile(id: string, name: string, size: number) {
  if (!/^[a-f0-9]{16}$/.test(id)) return { ok: false as const, message: 'Mã truyền file không hợp lệ' };
  if (open.has(id)) return { ok: false as const, message: 'File đang được nhận' };
  if (!Number.isFinite(size) || size < 0 || size > MAX_BYTES) return { ok: false as const, message: 'Kích thước file không hợp lệ' };
  const dir = downloadDir();
  mkdirSync(dir, { recursive: true });
  const path = uniquePath(dir, sanitizeFileName(name));
  // Phòng thủ thêm: đường dẫn cuối cùng phải nằm trong thư mục tải về.
  if (!resolve(path).startsWith(resolve(dir) + sep)) return { ok: false as const, message: 'Tên file không hợp lệ' };
  const stream = createWriteStream(path, { flags: 'wx' });
  open.set(id, { path, stream, size, written: 0 });
  return { ok: true as const, savedAs: path };
}

export function writeFile(id: string, data: Uint8Array) {
  const f = open.get(id);
  if (!f) return Promise.reject(new Error('File chưa được mở'));
  if (f.written + data.length > f.size) return Promise.reject(new Error('Dữ liệu vượt kích thước'));
  f.written += data.length;
  return new Promise<void>((res, rej) => f.stream.write(Buffer.from(data), (err) => (err ? rej(err) : res())));
}

export function endFile(id: string) {
  const f = open.get(id);
  open.delete(id);
  if (!f) return Promise.resolve();
  return new Promise<void>((res) => f.stream.end(() => res()));
}

export function abortFile(id: string) {
  const f = open.get(id);
  open.delete(id);
  if (!f) return;
  f.stream.destroy();
  try {
    rmSync(f.path, { force: true });
  } catch {
    /* bỏ qua */
  }
}

export function abortAll() {
  for (const id of [...open.keys()]) abortFile(id);
}

export function showInFolder(path: string) {
  const dir = resolve(downloadDir());
  const target = resolve(String(path));
  if (target.startsWith(dir + sep) && existsSync(target)) shell.showItemInFolder(target);
  else shell.openPath(dir);
}
