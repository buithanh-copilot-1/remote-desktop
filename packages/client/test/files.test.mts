/**
 * Kiểm tra truyền file bằng kênh giả lập (không cần trình duyệt): npm test
 *  - file nguyên vẹn phải nhận đủ và đúng
 *  - khối dữ liệu bị sửa phải bị phát hiện qua CRC32
 *  - mất khối phải bị phát hiện do thiếu dữ liệu
 */
import assert from 'node:assert/strict';
import { Crc32 } from '../src/crc32';
import { receiveFileFromChannel, sendFileOverChannel, type FileSink } from '../src/files';

type Tamper = (n: number, data: string | ArrayBuffer) => string | ArrayBuffer | undefined;

function fakePeer(tamper?: Tamper) {
  let n = 0;
  let onChannel: (ch: RTCDataChannel) => void = () => {};
  const remote = { label: '', readyState: 'open', onmessage: null, onclose: null, close() {} } as unknown as RTCDataChannel;
  const local = {
    label: '',
    readyState: 'open',
    bufferedAmount: 0,
    close() {},
    send(d: string | Uint8Array) {
      const data = typeof d === 'string' ? d : (d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer);
      const out = tamper ? tamper(n++, data) : data;
      if (out !== undefined) queueMicrotask(() => remote.onmessage?.({ data: out } as MessageEvent));
    },
  };
  const pc = {
    createDataChannel(label: string) {
      local.label = label;
      (remote as { label: string }).label = label;
      queueMicrotask(() => onChannel(remote));
      return local;
    },
  } as unknown as RTCPeerConnection;
  return { pc, onChannel: (fn: (ch: RTCDataChannel) => void) => (onChannel = fn) };
}

async function transfer(tamper?: Tamper) {
  const bytes = new Uint8Array(1_000_003).map((_, i) => (i * 7919) & 255);
  const written: Uint8Array[] = [];
  const sink: FileSink = {
    begin: async () => ({ ok: true, savedAs: 'x' }),
    write: async (_id, d) => void written.push(d),
    end: async () => {},
    abort: async () => {},
  };
  const peer = fakePeer(tamper);
  const result = new Promise<{ ok: boolean; message?: string }>((resolve) =>
    peer.onChannel((ch) => receiveFileFromChannel(ch, sink, () => {}, resolve)),
  );
  await sendFileOverChannel(peer.pc, '0123456789abcdef', new File([bytes], 'a.bin'), () => {});
  const r = await result;
  const got = new Uint8Array(written.reduce((s, w) => s + w.length, 0));
  let at = 0;
  for (const w of written) got.set(w, (at += w.length) - w.length);
  return { r, same: got.length === bytes.length && got.every((v, i) => v === bytes[i]) };
}

assert.equal(new Crc32().update(new TextEncoder().encode('123456789')).digest(), 0xcbf43926);

const ok = await transfer();
assert.equal(ok.r.ok, true);
assert.equal(ok.same, true);

const corrupt = await transfer((n, d) => {
  if (n === 5 && typeof d !== 'string') new Uint8Array(d)[10] ^= 1;
  return d;
});
assert.equal(corrupt.r.ok, false);
assert.match(corrupt.r.message ?? '', /Checksum/);

const missing = await transfer((n, d) => (n === 7 ? undefined : d));
assert.equal(missing.r.ok, false);
assert.match(missing.r.message ?? '', /Thiếu dữ liệu/);

console.log('✓ truyền file: nguyên vẹn, bị sửa, bị mất khối');
