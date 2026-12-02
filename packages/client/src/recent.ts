/** Danh sách máy đã kết nối gần đây, lưu trong localStorage (có try/catch vì có thể bị chặn). */
export interface RecentDevice {
  id: string;
  name: string;
  lastUsed: number;
}

const KEY = 'remotedesk.recent';

export function loadRecent(): RecentDevice[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as RecentDevice[]) : [];
    return Array.isArray(list) ? list.slice(0, 10) : [];
  } catch {
    return [];
  }
}

export function rememberDevice(id: string, name: string) {
  try {
    const list = loadRecent().filter((d) => d.id !== id);
    list.unshift({ id, name, lastUsed: Date.now() });
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 10)));
  } catch {
    /* bỏ qua */
  }
}

/** "482915307" -> "482 915 307" */
export function formatId(id: string) {
  return id.replace(/\D/g, '').replace(/(\d{3})(?=\d)/g, '$1 ');
}

export function relativeTime(ts: number) {
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60_000);
  if (min < 1) return 'vừa xong';
  if (min < 60) return `${min} phút trước`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} giờ trước`;
  return new Date(ts).toLocaleDateString('vi-VN');
}
