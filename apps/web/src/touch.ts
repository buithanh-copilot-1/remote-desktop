/**
 * Điều khiển bằng cảm ứng trên điện thoại.
 *
 * Hai chế độ:
 *  - 'pad'   (Touchpad): màn hình điện thoại như bàn rê chuột laptop. Kéo 1 ngón di con trỏ,
 *            chạm = click trái, chạm 2 ngón = click phải, kéo 2 ngón = cuộn, giữ rồi kéo = kéo thả.
 *  - 'touch' (Chạm trực tiếp): chạm vào đâu click vào đó, chạm giữ = click phải, chạm rồi kéo = kéo thả.
 * Cả hai: chụm 2 ngón để phóng to; khi đang phóng to, kéo 2 ngón để di chuyển khung nhìn.
 */
import { normalizedPoint } from '@remotedesk/client';
import type { InputEvent } from '@remotedesk/protocol';

export type TouchMode = 'pad' | 'touch';

interface Options {
  getMode: () => TouchMode;
  isEnabled: () => boolean;
}

const TAP_MS = 280;
const LONG_PRESS_MS = 500;
const MOVE_SLOP_PX = 8;
const PAD_SENSITIVITY = 1.4;
const SCROLL_FACTOR = 3;
const MAX_ZOOM = 4;

type Gesture =
  | { kind: 'none' }
  | { kind: 'one'; startX: number; startY: number; lastX: number; lastY: number; t0: number; moved: boolean; dragging: boolean; handled: boolean }
  | { kind: 'two'; d0: number; c0: { x: number; y: number }; last: { x: number; y: number }; t0: number; mode: 'undecided' | 'pinch' | 'scroll'; s0: number; tx0: number; ty0: number }
  | { kind: 'done' };

export function attachTouchInput(stage: HTMLElement, video: HTMLVideoElement, send: (e: InputEvent) => void, opts: Options) {
  let gesture: Gesture = { kind: 'none' };
  let longPress: ReturnType<typeof setTimeout> | null = null;
  const cursor = { x: 0.5, y: 0.5 };
  const zoom = { s: 1, tx: 0, ty: 0 };
  let pendingMove = false;

  const applyZoom = () => {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    zoom.s = Math.min(MAX_ZOOM, Math.max(1, zoom.s));
    zoom.tx = Math.min(0, Math.max(w - w * zoom.s, zoom.tx));
    zoom.ty = Math.min(0, Math.max(h - h * zoom.s, zoom.ty));
    video.style.transform = zoom.s === 1 ? '' : `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.s})`;
  };

  const sendCursor = () => {
    if (pendingMove) return;
    pendingMove = true;
    requestAnimationFrame(() => {
      pendingMove = false;
      send({ t: 'mm', x: cursor.x, y: cursor.y });
    });
  };

  const click = (b: 0 | 2, x: number, y: number) => {
    send({ t: 'md', b, x, y });
    send({ t: 'mu', b, x, y });
  };

  const pointAt = (t: Touch) => normalizedPoint(video, t.clientX, t.clientY);

  const clearLongPress = () => {
    if (longPress) clearTimeout(longPress);
    longPress = null;
  };

  const centroid = (a: Touch, b: Touch) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
  const distance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

  function onStart(e: TouchEvent) {
    e.preventDefault();
    const touches = e.targetTouches;
    if (touches.length === 1 && gesture.kind === 'none') {
      const t = touches[0];
      gesture = { kind: 'one', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY, t0: Date.now(), moved: false, dragging: false, handled: false };
      if (!opts.isEnabled()) return;
      if (opts.getMode() === 'touch') {
        const p = pointAt(t);
        cursor.x = p.x;
        cursor.y = p.y;
        sendCursor();
      }
      longPress = setTimeout(() => {
        if (gesture.kind !== 'one' || gesture.moved) return;
        gesture.handled = true;
        if (opts.getMode() === 'pad') {
          // Giữ rồi kéo = kéo thả.
          gesture.dragging = true;
          send({ t: 'md', b: 0, x: cursor.x, y: cursor.y });
          navigator.vibrate?.(15);
        } else {
          click(2, cursor.x, cursor.y);
          navigator.vibrate?.(15);
        }
      }, LONG_PRESS_MS);
    } else if (touches.length === 2) {
      clearLongPress();
      if (gesture.kind === 'one' && gesture.dragging) send({ t: 'mu', b: 0, x: cursor.x, y: cursor.y });
      const c = centroid(touches[0], touches[1]);
      gesture = { kind: 'two', d0: distance(touches[0], touches[1]), c0: c, last: c, t0: Date.now(), mode: 'undecided', s0: zoom.s, tx0: zoom.tx, ty0: zoom.ty };
    } else {
      clearLongPress();
      gesture = { kind: 'done' };
    }
  }

  function onMove(e: TouchEvent) {
    e.preventDefault();
    const touches = e.targetTouches;
    if (gesture.kind === 'one' && touches.length === 1) {
      const t = touches[0];
      const dx = t.clientX - gesture.lastX;
      const dy = t.clientY - gesture.lastY;
      gesture.lastX = t.clientX;
      gesture.lastY = t.clientY;
      if (!gesture.moved && Math.hypot(t.clientX - gesture.startX, t.clientY - gesture.startY) > MOVE_SLOP_PX) {
        gesture.moved = true;
        if (!gesture.dragging) clearLongPress();
      }
      if (!gesture.moved || !opts.isEnabled()) return;

      if (opts.getMode() === 'pad') {
        const rect = video.getBoundingClientRect();
        cursor.x = Math.min(1, Math.max(0, cursor.x + (dx / rect.width) * PAD_SENSITIVITY));
        cursor.y = Math.min(1, Math.max(0, cursor.y + (dy / rect.height) * PAD_SENSITIVITY));
        sendCursor();
      } else {
        if (!gesture.dragging && !gesture.handled) {
          gesture.dragging = true;
          const start = normalizedPoint(video, gesture.startX, gesture.startY);
          send({ t: 'md', b: 0, x: start.x, y: start.y });
        }
        const p = pointAt(t);
        cursor.x = p.x;
        cursor.y = p.y;
        sendCursor();
      }
    } else if (gesture.kind === 'two' && touches.length === 2) {
      const c = centroid(touches[0], touches[1]);
      const d = distance(touches[0], touches[1]);
      if (gesture.mode === 'undecided') {
        if (Math.abs(d - gesture.d0) > 24) gesture.mode = 'pinch';
        else if (Math.hypot(c.x - gesture.c0.x, c.y - gesture.c0.y) > 10) gesture.mode = 'scroll';
      }
      if (gesture.mode === 'pinch') {
        const rect = stage.getBoundingClientRect();
        const cx = gesture.c0.x - rect.left;
        const cy = gesture.c0.y - rect.top;
        const next = Math.min(MAX_ZOOM, Math.max(1, (gesture.s0 * d) / gesture.d0));
        // Giữ điểm giữa hai ngón cố định khi phóng to.
        const px = (cx - gesture.tx0) / gesture.s0;
        const py = (cy - gesture.ty0) / gesture.s0;
        zoom.s = next;
        zoom.tx = cx - px * next + (c.x - gesture.c0.x);
        zoom.ty = cy - py * next + (c.y - gesture.c0.y);
        applyZoom();
      } else if (gesture.mode === 'scroll') {
        const dx = c.x - gesture.last.x;
        const dy = c.y - gesture.last.y;
        if (zoom.s > 1) {
          zoom.tx += dx;
          zoom.ty += dy;
          applyZoom();
        } else if (opts.isEnabled()) {
          // Cuộn tự nhiên: kéo ngón lên = cuộn xuống.
          send({ t: 'wh', dx: -dx * SCROLL_FACTOR, dy: -dy * SCROLL_FACTOR });
        }
      }
      gesture.last = c;
    }
  }

  function onEnd(e: TouchEvent) {
    e.preventDefault();
    clearLongPress();
    const remaining = e.targetTouches.length;
    if (gesture.kind === 'one') {
      if (opts.isEnabled()) {
        if (gesture.dragging) send({ t: 'mu', b: 0, x: cursor.x, y: cursor.y });
        else if (!gesture.moved && !gesture.handled && Date.now() - gesture.t0 < TAP_MS) click(0, cursor.x, cursor.y);
      }
      gesture = remaining ? { kind: 'done' } : { kind: 'none' };
      return;
    }
    if (gesture.kind === 'two') {
      if (gesture.mode === 'undecided' && Date.now() - gesture.t0 < TAP_MS && opts.isEnabled()) {
        if (opts.getMode() === 'touch') {
          const p = normalizedPoint(video, gesture.c0.x, gesture.c0.y);
          cursor.x = p.x;
          cursor.y = p.y;
        }
        click(2, cursor.x, cursor.y);
      }
      gesture = remaining ? { kind: 'done' } : { kind: 'none' };
      return;
    }
    if (!remaining) gesture = { kind: 'none' };
  }

  stage.addEventListener('touchstart', onStart, { passive: false });
  stage.addEventListener('touchmove', onMove, { passive: false });
  stage.addEventListener('touchend', onEnd, { passive: false });
  stage.addEventListener('touchcancel', onEnd, { passive: false });
  window.addEventListener('resize', applyZoom);

  return {
    cursor: () => ({ ...cursor }),
    reset() {
      gesture = { kind: 'none' };
      clearLongPress();
      cursor.x = 0.5;
      cursor.y = 0.5;
      zoom.s = 1;
      zoom.tx = 0;
      zoom.ty = 0;
      applyZoom();
    },
  };
}
