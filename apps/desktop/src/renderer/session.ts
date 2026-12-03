import {
  SignalingClient,
  ViewerController,
  appendChat,
  attachDesktopInput,
  formatId,
  rememberDevice,
  renderTransfer,
  type ViewerStatus,
} from '@remotedesk/client';

const api = window.remotedesk;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

if (!navigator.userAgent.includes('Windows')) document.body.classList.add('no-mica');

async function main() {
  const [info, data, params] = await Promise.all([api.appInfo(), api.getData(), api.sessionParams()]);
  if (!params) {
    showOverlay('Không có thông tin kết nối', 'Hãy mở lại từ cửa sổ chính.');
    return;
  }

  const signaling = new SignalingClient({ url: data.serverUrl, role: 'viewer', name: info.hostName });
  const viewer = new ViewerController(signaling, info.hostName);
  const video = $<HTMLVideoElement>('video');
  let localViewOnly = params.viewOnly;
  let startedAt = 0;
  let hostName = formatId(params.deviceId);

  $('title').textContent = `${formatId(params.deviceId)} – RemoteDesk`;
  setViewOnlyButton();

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
        hostName = s.hostName;
        return showOverlay('Đang thiết lập kết nối…', 'Đang tìm đường kết nối giữa hai máy.');
      case 'connected':
        hideOverlay();
        startedAt = Date.now();
        rememberDevice(params.deviceId, s.hostName);
        $('title').textContent = `${s.hostName} (${formatId(params.deviceId)}) – RemoteDesk`;
        if (!s.permissions.input) {
          localViewOnly = true;
          setViewOnlyButton(true);
        }
        $('btn-file').classList.toggle('hidden', !s.permissions.files);
        $('btn-clipboard').classList.toggle('hidden', !s.permissions.clipboard);
        if (s.permissions.clipboard) api.watchClipboard(true);
        video.focus();
        return;
      case 'error':
        return showOverlay('Không kết nối được', s.message);
      case 'ended':
        api.watchClipboard(false);
        logEnd();
        return showOverlay('Phiên đã kết thúc', s.byHost ? 'Máy kia đã ngắt kết nối.' : 'Bạn đã ngắt kết nối.');
      default:
        return;
    }
  });

  // Chờ server trả 'welcome' rồi mới gửi yêu cầu kết nối.
  let started = false;
  signaling.on('welcome', () => {
    if (started) return;
    started = true;
    viewer.connect(params.deviceId, params.password, params.viewOnly);
  });
  signaling.start();

  const detach = attachDesktopInput(video, (evt) => viewer.sendInput(evt), () => viewer.canControl && !localViewOnly);

  // ------------------------------------------------------------ Màn hình, chat, clipboard, file
  viewer.on('screens', (screens, currentId) => {
    const sel = $<HTMLSelectElement>('screen-select');
    sel.innerHTML = '';
    for (const sc of screens) {
      const opt = document.createElement('option');
      opt.value = sc.id;
      opt.textContent = `${sc.label} – ${sc.width}×${sc.height}`;
      opt.selected = sc.id === currentId;
      sel.appendChild(opt);
    }
    $('screen-wrap').classList.toggle('hidden', screens.length < 2);
  });
  $<HTMLSelectElement>('screen-select').addEventListener('change', (e) => {
    viewer.selectScreen((e.target as HTMLSelectElement).value);
    video.focus();
  });

  let unread = 0;
  const sideOpen = () => !$('side').classList.contains('hidden');
  const toggleSide = (open = !sideOpen()) => {
    $('side').classList.toggle('hidden', !open);
    $('btn-chat').setAttribute('aria-pressed', String(open));
    if (open) {
      unread = 0;
      $('chat-badge').textContent = '';
    }
  };
  $('btn-chat').addEventListener('click', () => toggleSide());
  viewer.on('chat', (msg) => {
    appendChat($('chat-log'), msg);
    if (msg.from === 'peer' && !sideOpen()) $('chat-badge').textContent = `(${++unread})`;
  });
  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('chat-input');
    viewer.sendChat(input.value);
    input.value = '';
  });
  viewer.on('paused', (p) => ($('paused-note').textContent = p ? 'Máy kia đã tạm dừng điều khiển' : ''));

  // Clipboard tự đồng bộ hai chiều khi máy kia cho phép.
  api.onClipboardChanged((text) => viewer.sendClipboard(text));
  viewer.on('clipboard', (text) => api.writeClipboard(text));
  $('btn-clipboard').addEventListener('click', async () => {
    const text = await navigator.clipboard.readText().catch(() => '');
    if (text) viewer.sendClipboard(text);
  });

  const sendFiles = (files: FileList | File[]) => {
    if (!viewer.canSendFiles) return;
    toggleSide(true);
    for (const f of Array.from(files)) viewer.sendFile(f);
  };
  viewer.on('transfer', (info) => renderTransfer($('transfers'), info));
  $('btn-file').addEventListener('click', () => $<HTMLInputElement>('file-input').click());
  $<HTMLInputElement>('file-input').addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.files) sendFiles(input.files);
    input.value = '';
  });
  const stage = document.querySelector<HTMLElement>('.stage')!;
  stage.addEventListener('dragover', (e) => {
    if (!viewer.canSendFiles) return;
    e.preventDefault();
    $('drop').classList.remove('hidden');
  });
  stage.addEventListener('dragleave', () => $('drop').classList.add('hidden'));
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    $('drop').classList.add('hidden');
    if (e.dataTransfer?.files.length) sendFiles(e.dataTransfer.files);
  });

  // ------------------------------------------------------------ Thanh lệnh
  $('btn-viewonly').addEventListener('click', () => {
    localViewOnly = !localViewOnly;
    setViewOnlyButton();
  });
  $('btn-ctrl-esc').addEventListener('click', () => viewer.sendInput({ t: 'combo', codes: ['MetaLeft'] }));
  $('btn-alt-tab').addEventListener('click', () => viewer.sendInput({ t: 'combo', codes: ['AltLeft', 'Tab'] }));
  $('btn-task-mgr').addEventListener('click', () =>
    viewer.sendInput({ t: 'combo', codes: ['ControlLeft', 'ShiftLeft', 'Escape'] }),
  );
  $('btn-fullscreen').addEventListener('click', () => toggleFullscreen());
  $('btn-disconnect').addEventListener('click', () => {
    viewer.disconnect();
    window.close();
  });
  $('overlay-close').addEventListener('click', () => window.close());
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F11') {
      e.preventDefault();
      toggleFullscreen();
    }
  });
  window.addEventListener('beforeunload', () => {
    detach();
    if (viewer.status.s === 'connected') {
      viewer.disconnect();
      logEnd();
    }
    signaling.stop();
  });

  // ------------------------------------------------------------ Thanh trạng thái
  let prev: { bytes: number; at: number } | undefined;
  setInterval(async () => {
    if (viewer.status.s !== 'connected') return;
    const st = await viewer.getStats(prev);
    prev = { bytes: st.bytes, at: st.at };
    $('st-dot').className = `status-dot ${st.relayed ? 'wait' : 'on'}`;
    $('st-path').textContent = st.relayed ? 'Qua relay (TURN)' : 'Kết nối trực tiếp';
    $('st-rtt').textContent = st.rttMs !== null ? `${st.rttMs} ms` : '';
    $('st-fps').textContent = st.fps !== null ? `${st.fps} FPS` : '';
    $('st-kbps').textContent = st.kbps !== null ? `${(st.kbps / 1000).toFixed(1)} Mbps` : '';
  }, 1000);

  function setViewOnlyButton(force?: boolean) {
    if (force !== undefined) localViewOnly = force;
    $('btn-viewonly').setAttribute('aria-pressed', String(localViewOnly));
  }

  function logEnd() {
    if (!startedAt) return;
    api.addLog({ direction: 'out', peerName: hostName, peerId: params!.deviceId, startedAt, endedAt: Date.now() });
    startedAt = 0;
  }
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.querySelector('.stage')?.requestFullscreen();
}

function showOverlay(title: string, text: string) {
  $('overlay').classList.remove('hidden');
  $('overlay-title').textContent = title;
  $('overlay-text').textContent = text;
}

function hideOverlay() {
  $('overlay').classList.add('hidden');
}

main().catch((err) => {
  console.error(err);
  showOverlay('Lỗi', String(err));
});
