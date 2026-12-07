/* 순발력 서바이벌 릴레이 — 오프라인에서도 첫 화면이 뜨게 하는 서비스 워커예요.
 *
 * - 앱을 한 번 열면 index.html·아이콘·그때 받은 JS/CSS를 캐시에 남겨요.
 * - 화면 이동(navigation)은 네트워크를 먼저 보고, 실패하면 캐시로 대신해요.
 * - 해시가 붙은 빌드 자산은 캐시 우선으로 바로 열고, 뒤에서 새 파일로 바꿔 둬요.
 * - 토스 앱 WebView 에서는 src/main.tsx 가 이 파일을 등록하지 않아요.
 * - 파일을 고치면 CACHE_VERSION 을 올려 주세요. 예전 캐시는 activate 에서 지워요.
 */
const CACHE_VERSION = 'v1';
const CACHE_NAME = `survival-relay-${CACHE_VERSION}`;

// 서비스 워커 파일 위치를 기준으로 한 앱 루트예요(하위 폴더 호스팅에서도 맞아요).
const ROOT = new URL('./', self.location.href);
const shell = (path) => new URL(path, ROOT).href;

const SHELL_FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
].map(shell);

const INDEX_URL = shell('index.html');

/**
 * 빌드 결과물(index.html)이 가리키는 해시 자산(assets/*.js, *.css)을 찾아요.
 * 파일 이름에 해시가 붙어 빌드마다 달라져서, 설치할 때 index.html 을 읽고 캐시해 둬요.
 * 이렇게 해야 비행기 모드처럼 완전히 오프라인에서도 게임이 끝까지 돌아가요.
 */
const precacheBuildAssets = async () => {
  try {
    const response = await fetch(INDEX_URL, { cache: 'reload' });
    if (!response.ok) return;
    const html = await response.text();
    const urls = new Set();
    const pattern = /(?:src|href)="\.?\/?(assets\/[^"'?#]+\.(?:js|css))"/g;
    for (const match of html.matchAll(pattern)) {
      urls.add(shell(match[1]));
    }
    if (urls.size === 0) return;
    const cache = await caches.open(CACHE_NAME);
    await Promise.all([...urls].map((url) => cache.add(url).catch(() => {})));
  } catch {
    /* 오프라인 준비만 건너뛰어요 */
  }
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // 한 파일이 없어도 설치는 끝내요(그 파일만 다음에 네트워크로 받아요).
      await Promise.all(
        SHELL_FILES.map((url) =>
          cache.add(url).catch(() => {
            /* 무시해요 */
          }),
        ),
      );
      await precacheBuildAssets();
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('survival-relay-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

/** 같은 출처의 GET 요청만 다뤄요. 광고·분석 등 외부 요청은 그대로 통과시켜요. */
const isSameOriginGet = (request) => {
  if (request.method !== 'GET') return false;
  try {
    return new URL(request.url).origin === self.location.origin;
  } catch {
    return false;
  }
};

const putCopy = async (request, response) => {
  if (!response || !response.ok || response.type === 'opaque') return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch {
    /* 저장 실패는 무시해요 */
  }
};

/** 화면 이동: 새 화면을 먼저 시도하고, 오프라인이면 마지막 index.html 을 보여 줘요. */
const handleNavigation = async (request) => {
  try {
    const response = await fetch(request);
    await putCopy(request, response);
    return response;
  } catch {
    const cache = await caches.open(CACHE_NAME);
    const cached =
      (await cache.match(request, { ignoreSearch: true })) ||
      (await cache.match(INDEX_URL)) ||
      (await cache.match(shell('./')));
    if (cached) return cached;
    return new Response('오프라인이라 화면을 열지 못했어요. 연결을 확인하고 다시 열어 주세요.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
};

/** 정적 파일: 캐시를 먼저 쓰고, 뒤에서 조용히 새 버전으로 바꿔 둬요. */
const handleAsset = async (request, event) => {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then(async (response) => {
      await putCopy(request, response);
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(network);
    return cached;
  }

  const response = await network;
  if (response) return response;
  return new Response('', { status: 504, statusText: 'Offline' });
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isSameOriginGet(request)) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  event.respondWith(handleAsset(request, event));
});
