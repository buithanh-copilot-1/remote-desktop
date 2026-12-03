import {
  SignalingClient,
  ViewerController,
  appendChat,
  attachDesktopInput,
  renderTransfer,
  formatId,
  loadRecent,
  relativeTime,
  rememberDevice,
  type ViewerStatus,
} from '@remotedesk/client';
import type { InputEvent } from '@remotedesk/protocol';
import { attachTouchInput, type TouchMode } from './touch';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const SERVER_URL: string = import.meta.env.VITE_SIGNALING_URL ?? 'ws://localhost:8787';
const DEVICE_NAME = /iPhone|iPad/.test(navigator.userAgent)
  ? 'iPhone'
  : /Android/.test(navigator.userAgent)
    ? 'Điện thoại Android'
    : 'Trình duyệt web';

const signaling = new SignalingClient({ url: SERVER_URL, role: 'viewer', name: DEVICE_NAME });
const viewer = new ViewerController(signaling, DEVICE_NAME);
const video = $<HTMLVideoElement>('video');

let currentId = '';
let wakeLock: { release: () => Promise<void> } | null = null;

// ------------------------------------------------------------------ Máy chủ
signaling.on('state', (state) => {
  const el = $('server-status');
  if (state === 'online') el.innerHTML = '<span class="dot on"></span> Sẵn sàng';
  else if (state === 'connecting') el.innerHTML = '<span class="dot wait"></span> Đang kết nối máy chủ…';
  else el.innerHTML = '<span class="dot off"></span> Mất kết nối máy chủ';
});
signaling.on('welcome', () => refreshRecent());
signaling.start();

// ------------------------------------------------------------------ Màn hình kết nối
$('connect-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = ($('m-id') as HTMLInputElement).value.replace(/\D/g, '');
  const password = ($('m-pass') as HTMLInputElement).value;
  const viewOnly = ($('m-viewonly') as HTMLInputElement).checked;
  if (id.length !== 9) return void ($('connect-error').textContent = 'ID phải gồm 9 chữ số.');
  $('connect-error').textContent = '';
  currentId = id;
  ($('m-pass') as HTMLInputElement).value = '';
  enterSession();
  viewer.connect(id, password, viewOnly);
});

$<HTMLInputElement>('m-id').addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  el.value = formatId(el.value).slice(0, 11);
});

function renderRecent(online: Record<string, boolean> = {}) {
  const box = $('recent');
  const list = loadRecent();
  $('recent-empty').classList.toggle('hidden', list.length > 0);
  box.querySelectorAll('.list-row').forEach((n) => n.remove());
  for (const d of list.slice(0, 5)) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'list-row';
    const state = online[d.id] === undefined ? '' : online[d.id] ? ' · Trực tuyến' : ' · Ngoại tuyến';
    row.innerHTML = `<svg width="22" height="22" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="9" rx="1.5"/><path d="M5.5 14h5M8 11.5V14"/></svg>
      <span class="main"><span></span><span class="caption"></span></span>`;
    row.querySelector('.main span')!.textContent = d.name;
    row.querySelector('.main .caption')!.textContent = `${formatId(d.id)}${state} · ${relativeTime(d.lastUsed)}`;
    row.addEventListener('click', () => {
      ($('m-id') as HTMLInputElement).value = formatId(d.id);
      ($('m-pass') as HTMLInputElement).focus();
    });
    box.appendChild(row);
  }
}

async function refreshRecent() {
  const ids = loadRecent().map((d) => d.id);
  renderRecent(ids.length ? await signaling.getPresence(ids) : {});
}
renderRecent();

// ------------------------------------------------------------------ Phiên điều khiển
const send = (evt: InputEvent) => viewer.sendInput(evt);
let mode: TouchMode = 'pad';
const touch = attachTouchInput($('stage'), video, send, {
  getMode: () => mode,
  isEnabled: () => viewer.canControl,
});
// Trên máy tính bảng có chuột/bàn phím rời thì dùng luôn chuột và phím như bản desktop.
attachDesktopInput(video, send, () => viewer.canControl);

function enterSession() {
  $('screen-connect').classList.add('hidden');
  $('screen-session').classList.remove('hidden');
  showOverlay('Đang kết nối…', 'Đang gửi yêu cầu tới máy kia.');
  document.documentElement.requestFullscreen?.().catch(() => undefined);
  (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock
    ?.request('screen')
    .then((l) => (wakeLock = l))
    .catch(() => undefined);
}

function leaveSession() {
  video.srcObject = null;
  closeSheet();
  $('chat-log').innerHTML = '';
  $('transfers').innerHTML = '';
  $('screens-block').classList.add('hidden');
  hostClipboard = '';
  updateClipPreview();
  touch.reset();
  hideKeys();
  wakeLock?.release().catch(() => undefined);
  wakeLock = null;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
  $('screen-session').classList.add('hidden');
  $('screen-connect').classList.remove('hidden');
  refreshRecent();
}

viewer.on('stream', (stream) => {
  video.srcObject = stream;
  video.play().catch(() => undefined);
});

viewer.on('status', (s: ViewerStatus) => {
  switch (s.s) {
    case 'connecting':
      return showOverlay('Đang kết nối…', 'Đang gửi yêu cầu tới máy kia.');
    case 'waiting-accept':
      return showOverlay('Chờ chấp nhận', 'Người dùng máy kia cần bấm Chấp nhận.');
    case 'negotiating':
      return showOverlay('Đang thiết lập kết nối…', 'Đang tìm đường kết nối giữa hai máy.');
    case 'connected':
      hideOverlay();
      rememberDevice(currentId, s.hostName);
      $('mouse-buttons').classList.toggle('hidden', !s.permissions.input || mode !== 'pad');
      $('clipboard-block').classList.toggle('hidden', !s.permissions.clipboard);
      $('files-block').classList.toggle('hidden', !s.permissions.files);
      return;
    case 'error':
      return showOverlay('Không kết nối được', s.message);
    case 'ended':
      return showOverlay('Phiên đã kết thúc', s.byHost ? 'Máy kia đã ngắt kết nối.' : 'Bạn đã ngắt kết nối.');
    default:
      return;
  }
});

$('overlay-back').addEventListener('click', () => {
  if (viewer.status.s !== 'idle' && viewer.status.s !== 'error' && viewer.status.s !== 'ended') viewer.disconnect();
  hideOverlay();
  leaveSession();
});

$('btn-disconnect').addEventListener('click', () => {
  viewer.disconnect();
  hideOverlay();
  leaveSession();
});

function showOverlay(title: string, text: string) {
  $('overlay').classList.remove('hidden');
  $('overlay-title').textContent = title;
  $('overlay-text').textContent = text;
}
function hideOverlay() {
  $('overlay').classList.add('hidden');
}

// ------------------------------------------------------------------ Chế độ chạm / touchpad
function setMode(next: TouchMode) {
  mode = next;
  $('mode-pad').setAttribute('aria-pressed', String(next === 'pad'));
  $('mode-touch').setAttribute('aria-pressed', String(next === 'touch'));
  $('gesture-pad').classList.toggle('hidden', next !== 'pad');
  $('gesture-touch').classList.toggle('hidden', next !== 'touch');
  $('mouse-buttons').classList.toggle('hidden', next !== 'pad' || !viewer.canControl);
}
$('mode-pad').addEventListener('click', () => setMode('pad'));
$('mode-touch').addEventListener('click', () => setMode('touch'));
$('gesture-close').addEventListener('click', () => $('gesture-card').classList.add('hidden'));
$('btn-help').addEventListener('click', () => $('gesture-card').classList.toggle('hidden'));

// Nút chuột Trái/Phải ở chế độ Touchpad: giữ nút + kéo ngón khác trên màn hình = kéo thả.
for (const [id, b] of [['btn-left', 0], ['btn-right', 2]] as const) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const c = touch.cursor();
    send({ t: 'md', b, x: c.x, y: c.y });
  });
  const up = (e: Event) => {
    e.preventDefault();
    const c = touch.cursor();
    send({ t: 'mu', b, x: c.x, y: c.y });
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

// ------------------------------------------------------------------ Bàn phím
const kbInput = $<HTMLTextAreaElement>('kb-input');
const mods = new Set<string>();

function showKeys() {
  $('keys').classList.remove('hidden');
  $('btn-keyboard').setAttribute('aria-pressed', 'true');
  $('gesture-card').classList.add('hidden');
  $('mouse-buttons').classList.add('hidden');
  kbInput.focus();
}
function hideKeys() {
  $('keys').classList.add('hidden');
  $('btn-keyboard').setAttribute('aria-pressed', 'false');
  kbInput.blur();
  setMode(mode);
}
$('btn-keyboard').addEventListener('click', () => ($('keys').classList.contains('hidden') ? showKeys() : hideKeys()));

function updateModHint() {
  const names = [...mods].map((m) => m.replace('Left', '').replace('Control', 'Ctrl').replace('Meta', 'Win'));
  $('mod-hint').textContent = names.length ? `${names.join(' + ')} đang được giữ cho phím gõ tiếp theo` : '';
}

/** Gửi một phím, kèm các phím Ctrl/Alt/Win đang giữ (nếu có), rồi nhả chúng. */
function sendKey(code: string) {
  send({ t: 'combo', codes: [...mods, code] });
  clearMods();
}

function clearMods() {
  mods.clear();
  document.querySelectorAll<HTMLButtonElement>('[data-mod]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  updateModHint();
}

// Bấm nút trên thanh phím không được làm mất focus ô nhập (nếu không bàn phím điện thoại sẽ đóng).
$('keys').addEventListener('pointerdown', (e) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault();
});
$('keys').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  if (!btn) return;
  if (btn.dataset.mod) {
    const m = btn.dataset.mod;
    if (mods.has(m)) mods.delete(m);
    else mods.add(m);
    btn.setAttribute('aria-pressed', String(mods.has(m)));
    updateModHint();
  } else if (btn.dataset.key) {
    sendKey(btn.dataset.key);
  } else if (btn.dataset.combo) {
    send({ t: 'combo', codes: btn.dataset.combo.split(',') });
    clearMods();
  }
  kbInput.focus();
});

/** Ký tự đơn -> mã phím, để Ctrl + chữ hoạt động như phím tắt. */
function charToCode(ch: string): string | null {
  if (/^[a-z]$/i.test(ch)) return `Key${ch.toUpperCase()}`;
  if (/^\d$/.test(ch)) return `Digit${ch}`;
  if (ch === ' ') return 'Space';
  return null;
}

let composing = false;
function flushText() {
  const text = kbInput.value;
  kbInput.value = '';
  if (!text) return;
  if (mods.size && text.length === 1) {
    const code = charToCode(text);
    if (code) return sendKey(code);
  }
  send({ t: 'text', text });
}

kbInput.addEventListener('beforeinput', (e) => {
  if (e.inputType === 'deleteContentBackward') {
    e.preventDefault();
    sendKey('Backspace');
  } else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
    e.preventDefault();
    sendKey('Enter');
  }
});
kbInput.addEventListener('compositionstart', () => (composing = true));
kbInput.addEventListener('compositionend', () => {
  composing = false;
  flushText();
});
kbInput.addEventListener('input', () => {
  if (!composing) flushText();
});

// ------------------------------------------------------------------ Thanh trạng thái
let prev: { bytes: number; at: number } | undefined;
setInterval(async () => {
  if (viewer.status.s !== 'connected') return;
  const st = await viewer.getStats(prev);
  prev = { bytes: st.bytes, at: st.at };
  $('st-dot').className = `dot ${st.relayed ? 'wait' : 'on'}`;
  $('st-text').textContent = [st.rttMs !== null ? `${st.rttMs} ms` : '', st.relayed ? 'relay' : 'P2P'].filter(Boolean).join(' · ');
}, 1500);

// ------------------------------------------------------------------ Bảng công cụ: chat, clipboard, file, màn hình
let unread = 0;
let hostClipboard = '';
const sheetOpen = () => !$('sheet').classList.contains('hidden');

function openSheet() {
  $('sheet').classList.remove('hidden');
  $('btn-more').setAttribute('aria-expanded', 'true');
  $('gesture-card').classList.add('hidden');
  unread = 0;
  $('chat-badge').classList.add('hidden');
}
function closeSheet() {
  $('sheet').classList.add('hidden');
  $('btn-more').setAttribute('aria-expanded', 'false');
}
$('btn-more').addEventListener('click', () => (sheetOpen() ? closeSheet() : openSheet()));
$('sheet-close').addEventListener('click', closeSheet);

viewer.on('chat', (msg) => {
  appendChat($('chat-log'), msg);
  if (msg.from === 'peer' && !sheetOpen()) {
    unread += 1;
    $('chat-badge').textContent = String(unread);
    $('chat-badge').classList.remove('hidden');
    navigator.vibrate?.(30);
  }
});
$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('chat-input');
  viewer.sendChat(input.value);
  input.value = '';
});
viewer.on('paused', (p) => ($('paused-note').textContent = p ? '· máy tính đã tạm dừng điều khiển' : ''));

viewer.on('screens', (screens, currentIdOfScreen) => {
  const box = $('screens');
  box.innerHTML = '';
  for (const sc of screens) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = sc.label;
    b.setAttribute('aria-pressed', String(sc.id === currentIdOfScreen));
    b.addEventListener('click', () => viewer.selectScreen(sc.id));
    box.appendChild(b);
  }
  $('screens-block').classList.toggle('hidden', screens.length < 2);
});

// Trình duyệt điện thoại chỉ cho đọc/ghi clipboard khi người dùng bấm nút, nên dùng hai nút thay vì tự đồng bộ.
function updateClipPreview() {
  ($('clip-copy') as HTMLButtonElement).disabled = !hostClipboard;
  $('clip-preview').textContent = hostClipboard
    ? `Máy tính vừa copy: "${hostClipboard.slice(0, 80)}${hostClipboard.length > 80 ? '…' : ''}"`
    : '';
}
viewer.on('clipboard', (text) => {
  hostClipboard = text;
  updateClipPreview();
});
$('clip-send').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text && viewer.sendClipboard(text)) $('clip-preview').textContent = 'Đã dán sang máy tính, bấm Ctrl+V bên đó.';
  } catch {
    $('clip-preview').textContent = 'Trình duyệt không cho đọc clipboard. Hãy cho phép quyền clipboard.';
  }
});
$('clip-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(hostClipboard);
    $('clip-preview').textContent = 'Đã chép vào clipboard điện thoại.';
  } catch {
    $('clip-preview').textContent = 'Trình duyệt không cho ghi clipboard.';
  }
});

viewer.on('transfer', (info) => renderTransfer($('transfers'), info));
$('file-pick').addEventListener('click', () => $<HTMLInputElement>('file-input').click());
$<HTMLInputElement>('file-input').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  for (const f of Array.from(input.files ?? [])) viewer.sendFile(f);
  input.value = '';
});
