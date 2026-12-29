const CACHE = 'daily-quote-v16';
const SHELL = [
  './',
  './index.html',
  './style.css?v=16',
  './app.js?v=16',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-store' })
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then(r => r || caches.match('./index.html')))
  );
});

// 웹 푸시 수신: 배지(1) 설정 + 알림 표시 (iOS 정책상 showNotification 필수)
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let d = {};
    try {
      d = e.data ? e.data.json() : {};
    } catch (_) {
      d = { title: '오늘의_다짐.txt', body: e.data ? e.data.text() : '오늘의 다짐 1건이 도착했습니다.' };
    }

    // 앱 아이콘 빨간 배지 '1' 표시
    if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
      try {
        await self.navigator.setAppBadge(d.badge || 1);
      } catch (_) {}
    }

    await self.registration.showNotification(d.title || '오늘의_다짐.txt', {
      body: d.body || '매일아침다짐하나를 열어 오늘의 문장을 확인하세요.',
      icon: './icon-192.png',
      badge: './icon-192.png',
      tag: d.tag || 'daily-quote',
      data: { url: d.url || './' }
    });
  })());
});

// 알림 클릭 시 앱 포커스 또는 열기
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) {
        if ('focus' in c) return c.focus();
      }
      return clients.openWindow(url);
    })
  );
});
