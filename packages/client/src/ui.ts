/** Hàm vẽ giao diện nhỏ dùng chung (chat, tiến độ file) cho app Windows và web. Chỉ dùng textContent, không chèn HTML từ máy kia. */
import type { TransferInfo } from './files';
import type { ChatMessage } from './host';

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function appendChat(log: HTMLElement, msg: ChatMessage) {
  const el = document.createElement('div');
  el.className = `chat-msg ${msg.from === 'me' ? 'me' : 'peer'}`;
  el.textContent = msg.text;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date(msg.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  el.appendChild(time);
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
}

/** Thêm hoặc cập nhật một dòng tiến độ truyền file (theo id). */
export function renderTransfer(box: HTMLElement, info: TransferInfo, onOpen?: (path: string) => void) {
  let row = box.querySelector<HTMLElement>(`[data-transfer="${info.id}"]`);
  if (!row) {
    row = document.createElement('div');
    row.dataset.transfer = info.id;
    row.innerHTML = `<div class="row"><span class="name"></span><span class="pct caption"></span></div>
      <div class="bar"><span></span></div><div class="row"><span class="caption detail"></span></div>`;
    box.prepend(row);
  }
  row.className = `transfer ${info.state}`;
  const pct = info.size ? Math.floor((info.done / info.size) * 100) : 100;
  row.querySelector('.name')!.textContent = `${info.direction === 'in' ? '↓' : '↑'} ${info.name}`;
  row.querySelector('.pct')!.textContent = info.state === 'active' ? `${pct}%` : '';
  (row.querySelector('.bar span') as HTMLElement).style.width = `${info.state === 'done' ? 100 : pct}%`;
  const detail = row.querySelector('.detail')!;
  if (info.state === 'error') detail.textContent = info.message ?? 'Lỗi';
  else if (info.state === 'done') detail.textContent = `${formatBytes(info.size)} · ${info.direction === 'in' ? 'Đã nhận' : 'Đã gửi'}, checksum khớp`;
  else detail.textContent = `${formatBytes(info.done)} / ${formatBytes(info.size)}`;

  if (info.state === 'done' && info.savedAs && onOpen && !row.querySelector('button')) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.type = 'button';
    btn.textContent = 'Mở thư mục';
    btn.addEventListener('click', () => onOpen(info.savedAs!));
    row.querySelector('.detail')!.parentElement!.appendChild(btn);
  }
}
