const api = window.remotedesk;
const $ = (id: string) => document.getElementById(id)!;

let startedAt = Date.now();
let paused = false;

api.onBannerInfo((info) => {
  $('peer').textContent = info.peerName;
  startedAt = info.startedAt;
});

setInterval(() => {
  const s = Math.floor((Date.now() - startedAt) / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  $('elapsed').textContent = `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}, 1000);

$('pause').addEventListener('click', () => {
  paused = !paused;
  api.bannerAction(paused ? 'pause' : 'resume');
  $('pause').textContent = paused ? 'Tiếp tục' : 'Tạm dừng';
  $('headline').textContent = paused ? 'Đã tạm dừng điều khiển (vẫn đang chia sẻ màn hình)' : 'Máy tính đang được điều khiển từ xa';
});

$('disconnect').addEventListener('click', () => api.bannerAction('disconnect'));
$('chat').addEventListener('click', () => api.bannerAction('chat'));

export {};
