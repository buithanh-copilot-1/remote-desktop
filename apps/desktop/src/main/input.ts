/**
 * Thực thi lệnh chuột/phím nhận từ xa bằng nut-js (bản fork cộng đồng @nut-tree-fork/nut-js).
 *
 * Tọa độ đến dạng chuẩn hóa 0..1. Electron chạy ở chế độ per-monitor DPI aware nên nut-js
 * làm việc với pixel vật lý: nhân kích thước DIP với scaleFactor của màn hình.
 * Nếu thấy click bị lệch trên máy có scale 125%/150%, kiểm tra lại hàm toPhysical bên dưới.
 */
import { Button, Key, Point, keyboard, mouse } from '@nut-tree-fork/nut-js';
import { screen } from 'electron';
import type { InputEvent } from '@remotedesk/protocol';
import { currentDisplay } from './displays';

mouse.config.mouseSpeed = 100_000;
mouse.config.autoDelayMs = 0;
keyboard.config.autoDelayMs = 0;

/** KeyboardEvent.code -> tên phím trong enum Key của nut-js. */
const CODE_TO_KEY: Record<string, string> = {
  Escape: 'Escape', Tab: 'Tab', CapsLock: 'CapsLock', Space: 'Space', Enter: 'Enter',
  Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', PrintScreen: 'Print', ContextMenu: 'Menu',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  ShiftLeft: 'LeftShift', ShiftRight: 'RightShift', ControlLeft: 'LeftControl', ControlRight: 'RightControl',
  AltLeft: 'LeftAlt', AltRight: 'RightAlt', MetaLeft: 'LeftSuper', MetaRight: 'RightSuper',
  Minus: 'Minus', Equal: 'Equal', BracketLeft: 'LeftBracket', BracketRight: 'RightBracket',
  Backslash: 'Backslash', Semicolon: 'Semicolon', Quote: 'Quote', Comma: 'Comma', Period: 'Period',
  Slash: 'Slash', Backquote: 'Grave',
  NumpadAdd: 'Add', NumpadSubtract: 'Subtract', NumpadMultiply: 'Multiply', NumpadDivide: 'Divide',
  NumpadDecimal: 'Decimal', NumpadEnter: 'Enter', NumLock: 'NumLock', ScrollLock: 'ScrollLock', Pause: 'Pause',
};

function toKey(code: string): Key | undefined {
  let name = CODE_TO_KEY[code];
  if (!name) {
    if (/^Key[A-Z]$/.test(code)) name = code.slice(3); // KeyA -> A
    else if (/^Digit\d$/.test(code)) name = `Num${code.slice(5)}`; // Digit1 -> Num1
    else if (/^Numpad\d$/.test(code)) name = `NumPad${code.slice(6)}`; // Numpad1 -> NumPad1
    else if (/^F\d{1,2}$/.test(code)) name = code; // F1..F24
  }
  if (!name) return undefined;
  return (Key as unknown as Record<string, Key>)[name];
}

const BUTTONS = [Button.LEFT, Button.MIDDLE, Button.RIGHT] as const;

/**
 * Đổi tọa độ 0..1 trên màn hình đang chia sẻ sang pixel vật lý của Windows.
 * Dùng screen.dipToScreenPoint để đúng cả khi các màn hình có mức scale khác nhau (100%, 125%, 150%).
 */
function toPhysical(x: number, y: number) {
  const b = currentDisplay().bounds;
  const dip = { x: Math.round(b.x + x * (b.width - 1)), y: Math.round(b.y + y * (b.height - 1)) };
  if (process.platform === 'win32') {
    const p = screen.dipToScreenPoint(dip);
    return new Point(p.x, p.y);
  }
  const s = currentDisplay().scaleFactor;
  return new Point(Math.round(dip.x * s), Math.round(dip.y * s));
}

export function getScreenInfo() {
  const d = currentDisplay();
  return {
    width: Math.round(d.size.width * d.scaleFactor),
    height: Math.round(d.size.height * d.scaleFactor),
    scale: d.scaleFactor,
  };
}

/** Các lệnh chạy nối tiếp nhau để không bị đảo thứ tự (nhấn trước nhả sau). */
let queue: Promise<unknown> = Promise.resolve();
const held = new Set<Key>();
const heldButtons = new Set<Button>();

export function handleInput(evt: InputEvent) {
  queue = queue.then(() => run(evt)).catch((err) => console.error('[remotedesk] input lỗi:', err));
}

/** Nhả mọi phím/nút còn đang giữ khi phiên kết thúc, tránh máy bị kẹt Ctrl/Alt. */
export function releaseAllInput() {
  queue = queue
    .then(async () => {
      for (const k of held) await keyboard.releaseKey(k);
      for (const b of heldButtons) await mouse.releaseButton(b);
      held.clear();
      heldButtons.clear();
    })
    .catch(() => undefined);
}

async function run(evt: InputEvent) {
  switch (evt.t) {
    case 'mm':
      await mouse.setPosition(toPhysical(evt.x, evt.y));
      return;
    case 'md':
      await mouse.setPosition(toPhysical(evt.x, evt.y));
      heldButtons.add(BUTTONS[evt.b]);
      await mouse.pressButton(BUTTONS[evt.b]);
      return;
    case 'mu':
      await mouse.setPosition(toPhysical(evt.x, evt.y));
      heldButtons.delete(BUTTONS[evt.b]);
      await mouse.releaseButton(BUTTONS[evt.b]);
      return;
    case 'wh': {
      // nut-js cuộn theo "nấc"; 1 nấc ~ 100px trên Windows.
      const v = Math.round(evt.dy / 100) || Math.sign(evt.dy);
      const h = Math.round(evt.dx / 100) || Math.sign(evt.dx);
      if (v > 0) await mouse.scrollDown(v);
      if (v < 0) await mouse.scrollUp(-v);
      if (h > 0) await mouse.scrollRight(h);
      if (h < 0) await mouse.scrollLeft(-h);
      return;
    }
    case 'kd': {
      const k = toKey(evt.code);
      if (k === undefined) return;
      held.add(k);
      await keyboard.pressKey(k);
      return;
    }
    case 'ku': {
      const k = toKey(evt.code);
      if (k === undefined) return;
      held.delete(k);
      await keyboard.releaseKey(k);
      return;
    }
    case 'text':
      // Gõ cả chuỗi (từ bàn phím điện thoại). Ký tự Unicode như tiếng Việt có dấu phụ thuộc
      // khả năng của nut-js trên Windows; nếu lỗi, xem mục "Việc còn mở" trong README.
      await keyboard.type(evt.text);
      return;
    case 'combo': {
      const keys = evt.codes.map(toKey).filter((k): k is Key => k !== undefined);
      if (keys.length === 0) return;
      await keyboard.pressKey(...keys);
      await keyboard.releaseKey(...keys.slice().reverse());
      return;
    }
  }
}
