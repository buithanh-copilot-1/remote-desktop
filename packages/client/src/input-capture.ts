import type { InputEvent, MouseButton } from '@remotedesk/protocol';

/**
 * Đổi tọa độ trên thẻ <video> (object-fit: contain) sang tọa độ chuẩn hóa 0..1
 * của khung hình thật, có trừ phần viền đen hai bên.
 */
export function normalizedPoint(video: HTMLVideoElement, clientX: number, clientY: number) {
  const rect = video.getBoundingClientRect();
  const vw = video.videoWidth || rect.width;
  const vh = video.videoHeight || rect.height;
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  const ox = rect.left + (rect.width - dw) / 2;
  const oy = rect.top + (rect.height - dh) / 2;
  const x = (clientX - ox) / dw;
  const y = (clientY - oy) / dh;
  return { x: clamp01(x), y: clamp01(y), inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Bắt chuột và bàn phím trên thẻ video (dùng cho cửa sổ điều khiển trên máy tính).
 * Di chuột được gộp theo khung hình (~60 lần/giây) để không nghẽn DataChannel.
 * Trả về hàm gỡ toàn bộ listener.
 */
export function attachDesktopInput(
  video: HTMLVideoElement,
  send: (evt: InputEvent) => void,
  isEnabled: () => boolean = () => true,
) {
  let pendingMove: { x: number; y: number } | null = null;
  let raf = 0;
  const pressedKeys = new Set<string>();

  const flushMove = () => {
    raf = 0;
    if (pendingMove) send({ t: 'mm', ...pendingMove });
    pendingMove = null;
  };

  // Cảm ứng được xử lý riêng (apps/web/src/touch.ts), ở đây chỉ nhận chuột và bút.
  const onMove = (e: PointerEvent) => {
    if (!isEnabled() || e.pointerType === 'touch') return;
    const p = normalizedPoint(video, e.clientX, e.clientY);
    if (!p.inside) return;
    pendingMove = { x: p.x, y: p.y };
    if (!raf) raf = requestAnimationFrame(flushMove);
  };

  const onDown = (e: PointerEvent) => {
    if (!isEnabled() || e.pointerType === 'touch') return;
    video.focus();
    const p = normalizedPoint(video, e.clientX, e.clientY);
    if (!p.inside) return;
    e.preventDefault();
    video.setPointerCapture(e.pointerId);
    send({ t: 'md', b: e.button as MouseButton, x: p.x, y: p.y });
  };

  const onUp = (e: PointerEvent) => {
    if (!isEnabled() || e.pointerType === 'touch') return;
    const p = normalizedPoint(video, e.clientX, e.clientY);
    e.preventDefault();
    send({ t: 'mu', b: e.button as MouseButton, x: p.x, y: p.y });
  };

  const onWheel = (e: WheelEvent) => {
    if (!isEnabled()) return;
    e.preventDefault();
    // Chuẩn hóa về pixel (deltaMode 1 = dòng, 2 = trang).
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    send({ t: 'wh', dx: e.deltaX * k, dy: e.deltaY * k });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!isEnabled() || !e.code) return;
    e.preventDefault();
    pressedKeys.add(e.code);
    send({ t: 'kd', code: e.code });
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (!isEnabled() || !e.code) return;
    e.preventDefault();
    pressedKeys.delete(e.code);
    send({ t: 'ku', code: e.code });
  };

  /** Khi cửa sổ mất focus, nhả hết phím đang giữ để máy kia không bị "kẹt" Ctrl/Alt. */
  const releaseAll = () => {
    pressedKeys.forEach((code) => send({ t: 'ku', code }));
    pressedKeys.clear();
  };

  const onContext = (e: Event) => e.preventDefault();

  video.tabIndex = 0;
  video.addEventListener('pointermove', onMove);
  video.addEventListener('pointerdown', onDown);
  video.addEventListener('pointerup', onUp);
  video.addEventListener('wheel', onWheel, { passive: false });
  video.addEventListener('keydown', onKeyDown);
  video.addEventListener('keyup', onKeyUp);
  video.addEventListener('blur', releaseAll);
  video.addEventListener('contextmenu', onContext);

  return () => {
    releaseAll();
    if (raf) cancelAnimationFrame(raf);
    video.removeEventListener('pointermove', onMove);
    video.removeEventListener('pointerdown', onDown);
    video.removeEventListener('pointerup', onUp);
    video.removeEventListener('wheel', onWheel);
    video.removeEventListener('keydown', onKeyDown);
    video.removeEventListener('keyup', onKeyUp);
    video.removeEventListener('blur', releaseAll);
    video.removeEventListener('contextmenu', onContext);
  };
}
