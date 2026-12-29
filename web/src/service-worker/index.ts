import { version } from '$app/environment';
import { assets, immutable, prerendered } from '$app/manifest';
import { self } from '$app/service-worker';

const CACHE_PREFIX = 'pntr-app-';
const CACHE_NAME = `${CACHE_PREFIX}${version}`;

function resolveScopedUrl(pathname: string): URL {
	const relative = pathname.replace(/^\/+/, '');
	return new URL(relative, self.registration.scope);
}

function getPrecacheUrls(): string[] {
	const urls = new Set<string>([new URL('./', self.registration.scope).href]);
	for (const entry of [...immutable, ...assets, ...prerendered]) {
		urls.add(resolveScopedUrl(entry.path).href);
	}
	return [...urls];
}

const PRECACHE_URLS = getPrecacheUrls();
const PRECACHE_SET = new Set(PRECACHE_URLS);

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE_NAME);
			await cache.addAll(PRECACHE_URLS);
		})()
	);
});

self.addEventListener('message', (event) => {
	const data = event.data as unknown;
	if (typeof data === 'object' && data !== null && 'type' in data && data.type === 'SKIP_WAITING') {
		void self.skipWaiting();
	}
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(
				keys
					.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
					.map((key) => caches.delete(key))
			);
			await self.clients.claim();
		})()
	);
});

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;

	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	if (PRECACHE_SET.has(url.href)) {
		event.respondWith(
			(async () => {
				const cache = await caches.open(CACHE_NAME);
				const cached = await cache.match(request);
				if (cached) return cached;
				const response = await fetch(request);
				if (response.ok) {
					await cache.put(request, response.clone());
				}
				return response;
			})()
		);
		return;
	}

	if (request.mode === 'navigate') {
		event.respondWith(
			(async () => {
				const cache = await caches.open(CACHE_NAME);
				try {
					const response = await fetch(request);
					if (response.ok) {
						await cache.put(request, response.clone());
					}
					return response;
				} catch {
					const fallback =
						(await cache.match(request)) ??
						(await cache.match(new URL('./', self.registration.scope).href));
					if (fallback) return fallback;
					throw new Error('Offline and no cached page available');
				}
			})()
		);
	}
});
