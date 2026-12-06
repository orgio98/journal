// 여백의 기록 — 서비스 워커 (오프라인 실행용)
// 앱 파일: 네트워크 우선 → 실패 시 캐시 (배포하면 다음 실행에 바로 반영)
// CDN(exifr): 캐시 우선
// GitHub API · 지도/지오코딩: 캐시하지 않음
const VERSION = 'v4.3.1';
const CACHE = `yeobaek-${VERSION}`;
const SHELL = [
  './', 'index.html', 'assets/app.css', 'assets/app.js', 'assets/ics.js', 'assets/model.js',
  'assets/store.js', 'assets/sync.js', 'assets/exif.js', 'assets/events.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('yeobaek-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(req)
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
    );
    return;
  }

  if (url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
        return res;
      }))
    );
  }
  // 그 외(api.github.com, script.google.com, nominatim 등)는 브라우저 기본 동작
});
