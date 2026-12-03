import { screen, type Display } from 'electron';
import type { ScreenDesc } from '@remotedesk/protocol';

/** Màn hình đang được chia sẻ (mặc định là màn hình chính). */
let currentId: number | null = null;

export function currentDisplay(): Display {
  const all = screen.getAllDisplays();
  return all.find((d) => d.id === currentId) ?? screen.getPrimaryDisplay();
}

export function selectDisplay(id: string) {
  const found = screen.getAllDisplays().find((d) => String(d.id) === id);
  if (!found) return false;
  currentId = found.id;
  return true;
}

export function resetDisplay() {
  currentId = null;
}

export function listDisplays(): { screens: ScreenDesc[]; currentId: string } {
  const primaryId = screen.getPrimaryDisplay().id;
  const screens = screen.getAllDisplays().map((d, i) => ({
    id: String(d.id),
    label: `${d.label || `Màn hình ${i + 1}`}${d.id === primaryId ? ' (chính)' : ''}`,
    width: Math.round(d.size.width * d.scaleFactor),
    height: Math.round(d.size.height * d.scaleFactor),
    primary: d.id === primaryId,
  }));
  return { screens, currentId: String(currentDisplay().id) };
}
