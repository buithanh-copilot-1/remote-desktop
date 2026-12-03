import {
  HostController,
  SignalingClient,
  appendChat,
  formatId,
  renderTransfer,
  loadRecent,
  relativeTime,
  type IncomingRequest,
} from '@remotedesk/client';
import type { Permissions } from '@remotedesk/protocol';

const api = window.remotedesk;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

if (!navigator.userAgent.includes('Windows')) document.body.classList.add('no-mica');

interface LogEntry {
  direction: 'in' | 'out';
  peerName: string;
  peerId?: string;
  startedAt: number;
  endedAt: number;
}

async function main() {
  const [info, data] = await Promise.all([api.appInfo(), api.getData()]);

  api.onUpdateReady((version) => {
    $('update-text').textContent = 'Đã tải bản ' + version + '. Cập nhật khi bạn thoát app, hoặc khởi động lại ngay.';
    $('update-bar').hidden = false;
  });
  $('update-install').addEventListener('click', () => api.installUpdate());

  // ---------------------------------------------------------------- Signaling
  const signaling = new SignalingClient({
    url: data.serverUrl,
    role: 'host',
    name: info.hostName,
    credentials: data.deviceId && data.deviceSecret ? { deviceId: data.deviceId, deviceSecret: data.deviceSecret } : null,
  });

  signaling.on('credentials', (c) => api.updateData({ deviceId: c.deviceId, deviceSecret: c.deviceSecret }));
  signaling.on('state', (state) => {
    const el = $('server-status');
    if (state === 'online') el.innerHTML = '<span class="status-dot on"></span> Đã kết nối máy chủ an toàn';
    else if (state === 'connecting') el.innerHTML = '<span class="status-dot wait"></span> Đang kết nối máy chủ…';
    else el.innerHTML = '<span class="status-dot off"></span> Mất kết nối máy chủ';
  });
  signaling.on('welcome', () => {
    if (signaling.deviceId) $('my-id').textContent = formatId(signaling.deviceId);
    refreshRecentPresence();
  });
  signaling.on('error', (code, message) => console.warn('[remotedesk] server:', code, message));

  // ---------------------------------------------------------------- Host (máy này)
  const host = new HostController({
    signaling,
    hostName: info.hostName,
    getScreenStream: () =>
      navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false }),
    getScreenInfo: () => api.screenInfo(),
    askUser,
    onInput: (evt) => api.sendInput(evt),
    listScreens: () => api.listScreens(),
    selectScreen: async (id) => {
      if (!(await api.selectScreen(id))) throw new Error('Không tìm thấy màn hình');
      return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false });
    },
    onClipboard: (text) => api.writeClipboard(text),
    fileSink: {
      begin: (id, name, size) => api.fileBegin(id, name, size),
      write: (id, data) => api.fileWrite(id, data),
      end: (id) => api.fileEnd(id),
      abort: (id) => api.fileAbort(id),
    },
  });

  // Clipboard máy này đổi -> gửi sang người điều khiển (chỉ khi được phép).
  api.onClipboardChanged((text) => host.sendClipboard(text));
  host.on('chat', (msg) => {
    appendChat($('chat-log'), msg);
    if (msg.from === 'peer') api.focusMain();
  });
  host.on('transfer', (info) => renderTransfer($('transfers'), info, (path) => api.showFile(path)));
  host.on('paused', (p) => ($('session-pause').textContent = p ? 'Tiếp tục' : 'Tạm dừng'));
  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('chat-input') as HTMLInputElement;
    host.sendChat(input.value);
    input.value = '';
  });
  $('session-pause').addEventListener('click', () => host.setPaused(!host.paused));
  $('session-end').addEventListener('click', () => host.endSession());

  host.setEnabled(data.allowIncoming);
  ($('allow-incoming') as HTMLInputElement).checked = data.allowIncoming;
  $('my-pass').textContent = host.password;

  host.on('password', (p) => ($('my-pass').textContent = p));

  let current: { peerName: string; startedAt: number } | null = null;
  // Thống kê video đang gửi: FPS, Mbps, độ trễ; lý do hạ chất lượng (cpu/bandwidth) cũng ghi vào log.
  let prevStats: { bytes: number; at: number } | undefined;
  let tick = 0;
  setInterval(async () => {
    if (!current) {
      prevStats = undefined;
      return;
    }
    const st = await host.getStats(prevStats).catch(() => null);
    if (!st) return;
    prevStats = { bytes: st.bytes, at: st.at };
    const limit = st.limitedBy === 'cpu' ? 'CPU quá tải' : st.limitedBy === 'bandwidth' ? 'mạng chậm' : '';
    const parts = [
      st.fps !== null ? st.fps + ' FPS' : '… FPS',
      st.mbps !== null ? st.mbps.toFixed(1) + ' Mbps' : '… Mbps',
      st.rttMs !== null ? st.rttMs + ' ms' : '… ms',
      st.width && st.height ? st.width + '×' + st.height : '',
      st.relayed ? 'qua relay' : 'trực tiếp',
      limit ? 'bị hạ chất lượng: ' + limit : '',
    ].filter(Boolean);
    $('host-stats').textContent = parts.join(' · ');
    if (++tick % 5 === 0) api.log('stats ' + parts.join(' | '));
  }, 1000);

  host.on('session', (s) => {
    $('session-card').classList.toggle('hidden', !s);
    if (s) {
      current = { peerName: s.name, startedAt: s.startedAt };
      api.showBanner(current);
      $('session-title').textContent = `${s.name} đang điều khiển máy này`;
      $('chat-log').innerHTML = '';
      $('transfers').innerHTML = '';
      $('session-pause').textContent = 'Tạm dừng';
      if (s.permissions.clipboard) api.watchClipboard(true);
    } else {
      api.hideBanner();
      api.releaseAllInput();
      api.watchClipboard(false);
      api.resetScreen();
      if (current) {
        const entry: LogEntry = { direction: 'in', peerName: current.peerName, startedAt: current.startedAt, endedAt: Date.now() };
        api.addLog(entry as unknown as Record<string, unknown>);
        current = null;
      }
    }
  });

  api.onBannerAction((action) => {
    if (action === 'pause') host.setPaused(true);
    if (action === 'resume') host.setPaused(false);
    if (action === 'disconnect') host.endSession();
    if (action === 'chat') api.focusMain();
  });

  $('allow-incoming').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    host.setEnabled(on);
    api.updateData({ allowIncoming: on });
  });
  $('new-pass').addEventListener('click', () => host.regeneratePassword());
  $('copy-id').addEventListener('click', async () => {
    if (!signaling.deviceId) return;
    await navigator.clipboard.writeText(`RemoteDesk\nID: ${formatId(signaling.deviceId)}\nMật khẩu: ${host.password}`);
    $('copy-id').title = 'Đã sao chép';
  });

  // ---------------------------------------------------------------- Điều khiển máy khác
  $('connect-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = ($('partner-id') as HTMLInputElement).value.replace(/\D/g, '');
    const password = ($('partner-pass') as HTMLInputElement).value;
    const viewOnly = (document.querySelector('input[name="mode"]:checked') as HTMLInputElement).value === 'view';
    const err = $('connect-error');
    if (id.length !== 9) return void (err.textContent = 'ID phải gồm 9 chữ số.');
    if (id === signaling.deviceId) return void (err.textContent = 'Đây là ID của chính máy này.');
    err.textContent = '';
    api.openSession({ deviceId: id, password, viewOnly });
    ($('partner-pass') as HTMLInputElement).value = '';
    setTimeout(renderRecent, 1000);
  });

  function renderRecent(online: Record<string, boolean> = {}) {
    const box = $('recent');
    const list = loadRecent();
    $('recent-empty').classList.toggle('hidden', list.length > 0);
    box.querySelectorAll('.list-row').forEach((n) => n.remove());
    for (const d of list.slice(0, 5)) {
      const row = document.createElement('button');
      row.className = 'list-row';
      row.type = 'button';
      const state = online[d.id] === undefined ? '' : online[d.id] ? ' · Trực tuyến' : ' · Ngoại tuyến';
      row.innerHTML = `
        <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="9" rx="1.5"/><path d="M5.5 14h5M8 11.5V14"/></svg>
        <span class="main"><span></span><span class="caption"></span></span>`;
      row.querySelector('.main span')!.textContent = d.name;
      row.querySelector('.main .caption')!.textContent = `${formatId(d.id)}${state} · ${relativeTime(d.lastUsed)}`;
      row.addEventListener('click', () => {
        ($('partner-id') as HTMLInputElement).value = formatId(d.id);
        ($('partner-pass') as HTMLInputElement).focus();
      });
      box.appendChild(row);
    }
  }

  async function refreshRecentPresence() {
    const ids = loadRecent().map((d) => d.id);
    renderRecent(ids.length ? await signaling.getPresence(ids) : {});
  }

  // ---------------------------------------------------------------- Lịch sử, Cài đặt, điều hướng
  async function renderHistory() {
    const { log } = (await api.getData()) as { log: LogEntry[] };
    const box = $('history');
    box.innerHTML = '';
    if (!log.length) {
      box.innerHTML = '<p class="caption">Chưa có phiên nào.</p>';
      return;
    }
    for (const e of log) {
      const mins = Math.max(1, Math.round((e.endedAt - e.startedAt) / 60_000));
      const row = document.createElement('div');
      row.className = 'list-row';
      row.style.cursor = 'default';
      row.innerHTML = `<span class="main"><span></span><span class="caption"></span></span>`;
      row.querySelector('.main span')!.textContent =
        e.direction === 'in' ? `${e.peerName} đã điều khiển máy này` : `Đã điều khiển ${e.peerName}`;
      row.querySelector('.main .caption')!.textContent = `${new Date(e.startedAt).toLocaleString('vi-VN')} · ${mins} phút`;
      box.appendChild(row);
    }
  }

  ($('server-url') as HTMLInputElement).value = data.serverUrl;
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = ($('server-url') as HTMLInputElement).value.trim();
    if (!/^wss?:\/\//.test(url)) return void ($('settings-msg').textContent = 'Địa chỉ phải bắt đầu bằng ws:// hoặc wss://');
    await api.updateData({ serverUrl: url });
    location.reload();
  });

  function showView(view: string) {
    document.querySelectorAll<HTMLElement>('[data-page]').forEach((p) => p.classList.toggle('hidden', p.id !== `view-${view}`));
    document.querySelectorAll<HTMLAnchorElement>('.nav a').forEach((a) => {
      if (a.dataset.view === view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (view === 'history') renderHistory();
    if (view === 'connect') refreshRecentPresence();
  }
  document.querySelectorAll<HTMLAnchorElement>('.nav a').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      showView(a.dataset.view!);
    }),
  );

  renderRecent();
  signaling.start();
}

// ---------------------------------------------------------------- Hộp thoại yêu cầu kết nối
function askUser(req: IncomingRequest): Promise<Permissions | null> {
  return new Promise((resolve) => {
    api.focusMain();
    const dlg = $('incoming');
    $('incoming-name').textContent = req.name;
    const permInput = $('perm-input') as HTMLInputElement;
    permInput.checked = !req.viewOnly;
    permInput.disabled = req.viewOnly;
    dlg.classList.remove('hidden');

    let left = 30;
    $('incoming-countdown').textContent = String(left);
    const timer = setInterval(() => {
      left -= 1;
      $('incoming-countdown').textContent = String(left);
      if (left <= 0) done(null);
    }, 1000);

    function done(result: Permissions | null) {
      clearInterval(timer);
      dlg.classList.add('hidden');
      $('incoming-accept').onclick = null;
      $('incoming-decline').onclick = null;
      resolve(result);
    }

    const permClipboard = $('perm-clipboard') as HTMLInputElement;
    const permFiles = $('perm-files') as HTMLInputElement;
    permClipboard.checked = true;
    permFiles.checked = false;
    $('incoming-accept').onclick = () =>
      done({ input: permInput.checked, clipboard: permClipboard.checked, files: permFiles.checked });
    $('incoming-decline').onclick = () => done(null);
    $('incoming-decline').focus();
  });
}

main().catch((err) => console.error('[remotedesk] khởi động lỗi', err));
