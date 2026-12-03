/**
 * Theo dõi clipboard (chữ) của máy này và báo cho các cửa sổ đang đăng ký.
 * Windows không có sự kiện clipboard trong Electron nên kiểm tra định kỳ 0,8 giây/lần,
 * chỉ khi có phiên đang bật quyền clipboard.
 */
import { clipboard, type WebContents } from 'electron';

const subscribers = new Set<WebContents>();
let timer: NodeJS.Timeout | null = null;
let last = '';

function tick() {
  const text = clipboard.readText();
  if (text === last) return;
  last = text;
  for (const wc of subscribers) {
    if (wc.isDestroyed()) subscribers.delete(wc);
    else wc.send('clipboard:changed', text);
  }
}

export function watchClipboard(wc: WebContents, on: boolean) {
  if (on) {
    subscribers.add(wc);
    wc.once('destroyed', () => watchClipboard(wc, false));
    // Không gửi nội dung đang có sẵn: chỉ gửi khi người dùng copy cái mới.
    if (!timer) {
      last = clipboard.readText();
      timer = setInterval(tick, 800);
    }
  } else {
    subscribers.delete(wc);
    if (subscribers.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  }
}

/** Ghi clipboard từ máy kia gửi sang. Ghi nhớ giá trị để không gửi ngược lại (tránh vòng lặp). */
export function writeClipboard(text: string) {
  last = text;
  clipboard.writeText(text);
}
