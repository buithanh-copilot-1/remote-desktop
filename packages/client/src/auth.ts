/**
 * Xác thực kiểu challenge–response: mật khẩu không bao giờ đi qua mạng.
 * Host gửi nonce ngẫu nhiên, Viewer trả HMAC-SHA256(mật khẩu, nonce).
 */

const PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // bỏ i, l, o, 0, 1 cho dễ đọc

function randomIndex(max: number) {
  // Lấy mẫu loại bỏ để không lệch phân phối.
  const limit = Math.floor(256 / max) * max;
  const buf = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

/** Mật khẩu tạm 6 ký tự, sinh trên máy Host. */
export function generatePassword(length = 6) {
  let out = '';
  for (let i = 0; i < length; i++) out += PASSWORD_ALPHABET[randomIndex(PASSWORD_ALPHABET.length)];
  return out;
}

export function randomNonce(bytes = 24) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

function toHex(buf: Uint8Array) {
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Chuẩn hóa mật khẩu người dùng gõ: bỏ khoảng trắng, chữ thường. */
export function normalizePassword(password: string) {
  return password.replace(/\s+/g, '').toLowerCase();
}

export async function hmacHex(password: string, nonce: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(normalizePassword(password)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(nonce));
  return toHex(new Uint8Array(sig));
}

/** So sánh chuỗi không rò rỉ thời gian. */
export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
