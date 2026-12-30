import { isNativeMobile, isTauri } from '../platform/runtime';
import { API_BASE } from '../config/api';

// Offline Image Cache using CacheStorage and IndexedDB fallback
const CACHE_NAME = 'yorumi_images_cache_v1';
const IDB_NAME = 'yorumi_offline_image_store_v1';
const IDB_STORE = 'images';
const IDB_VERSION = 1;

const buildTauriImageProxyUrl = (rawUrl: string, referer?: string): string => {
    const isWindows = typeof navigator !== 'undefined' && /windows|android/i.test(navigator.userAgent);
    const origin = isWindows ? 'http://yorumi-media.localhost' : 'yorumi-media://localhost';
    const refParam = referer ? `&referer=${encodeURIComponent(referer)}` : '';
    return `${origin}/stream?url=${encodeURIComponent(rawUrl)}${refParam}`;
};

const inferImageReferer = (rawUrl: string): string | undefined => {
    try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        if (/mkcdn|mangakatana/.test(host)) return 'https://mangakatana.com/';
        if (/mangadex/.test(host)) return 'https://mangadex.org/';
        if (/novelfire/.test(host)) return 'https://novelfire.net/';
        if (/novgo|allnovelfull|novelbin/.test(host)) return 'https://novgo.net/';
        if (/novelcool/.test(host)) return 'https://www.novelcool.com/';
        if (/novelbuddy/.test(host)) return 'https://novelbuddy.me/';
        if (/youtube-anime|allanime|allmanga/.test(host)) return 'https://allmanga.to/';
        return `${parsed.origin}/`;
    } catch {
        return undefined;
    }
};

let cacheStoragePromise: Promise<Cache | null> | null = null;
const getCacheStorage = (): Promise<Cache | null> => {
    if (cacheStoragePromise) return cacheStoragePromise;
    if (typeof window === 'undefined' || !('caches' in window)) {
        return Promise.resolve(null);
    }
    cacheStoragePromise = window.caches.open(CACHE_NAME).catch(() => {
        cacheStoragePromise = null;
        return null;
    });
    return cacheStoragePromise;
};

let idbPromise: Promise<IDBDatabase> | null = null;
const memoryBlobUrlMap = new Map<string, string>();
const MAX_MEMORY_BLOB_URLS = 500;

const setMemoryBlobUrl = (key: string, objectUrl: string) => {
    if (memoryBlobUrlMap.has(key)) {
        memoryBlobUrlMap.delete(key);
    }
    memoryBlobUrlMap.set(key, objectUrl);
    // Keep up to 500 entries in map; avoid revoking mid-session because mounted <img> nodes may still display them.
    if (memoryBlobUrlMap.size > MAX_MEMORY_BLOB_URLS) {
        const oldestKey = memoryBlobUrlMap.keys().next().value;
        if (oldestKey) {
            memoryBlobUrlMap.delete(oldestKey);
        }
    }
};

function getIdb(): Promise<IDBDatabase> {
    if (idbPromise) return idbPromise;

    idbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB not supported'));
            return;
        }

        const request = indexedDB.open(IDB_NAME, IDB_VERSION);
        request.onupgradeneeded = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
                db.createObjectStore(IDB_STORE);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

    return idbPromise;
}

export function isOfflineEnv(): boolean {
    return typeof navigator !== 'undefined' && !navigator.onLine;
}

const cacheImagePending = new Map<string, Promise<string>>();

export async function cacheImage(url: string): Promise<string> {
    const pending = cacheImagePending.get(url);
    if (pending) return pending;
    const request = cacheImageOnce(url).finally(() => cacheImagePending.delete(url));
    cacheImagePending.set(url, request);
    return request;
}

const TAURI_PROXY_FIRST_HOSTS = /(?:s4\.anilist\.co|image\.tmdb\.org|artworks\.thetvdb\.com|cdn\.myanimelist\.net|media\.kitsu\.app|img1\.ak\.crunchyroll\.com|uploads\.mangadex\.org|mangakatana\.|mkcdn\.|novelfire\.|novgo\.|novelbin\.|novelcool\.|novelbuddy\.|wp\.youtube-anime\.com|images\.metahub\.space)/i;

const shouldUseTauriProxyFirst = (rawUrl: string): boolean => {
    if (!isTauri() || !/^https?:\/\//i.test(rawUrl)) return false;
    try {
        return TAURI_PROXY_FIRST_HOSTS.test(new URL(rawUrl).hostname);
    } catch {
        return false;
    }
};

async function cacheImageOnce(url: string): Promise<string> {
    const rawUrl = String(url || '').trim();
    if (!rawUrl || rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) {
        return rawUrl;
    }

    if (memoryBlobUrlMap.has(rawUrl)) {
        return memoryBlobUrlMap.get(rawUrl)!;
    }

    try {
        let response: Response | null = null;
        if (shouldUseTauriProxyFirst(rawUrl)) {
            response = await fetch(buildTauriImageProxyUrl(rawUrl)).catch(() => null);
        } else {
            response = await fetch(rawUrl, { mode: 'cors' }).catch(() => null);
        }
        if ((!response || !response.ok) && isTauri() && /^https?:\/\//i.test(rawUrl)) {
            const referer = inferImageReferer(rawUrl);
            if (referer) {
                response = await fetch(buildTauriImageProxyUrl(rawUrl, referer)).catch(() => null);
            }
            if (!response || !response.ok) {
                response = await fetch(buildTauriImageProxyUrl(rawUrl)).catch(() => null);
            }
        }
        if ((!response || !response.ok) && !isTauri() && isNativeMobile() && /^https?:\/\//i.test(rawUrl)) {
            const referer = inferImageReferer(rawUrl) || '';
            response = await fetch(`http://127.0.0.1:18765/proxy?url=${encodeURIComponent(rawUrl)}&referer=${encodeURIComponent(referer)}`).catch(() => null);
        }
        if ((!response || !response.ok) && !isTauri() && !isNativeMobile() && API_BASE && /^https?:\/\//i.test(rawUrl)) {
            response = await fetch(`${API_BASE}/image/proxy?url=${encodeURIComponent(rawUrl)}`).catch(() => null);
        }
        if (!response || !response.ok) return rawUrl;

        const blob = await response.blob();
        if (!blob || blob.size === 0) return rawUrl;

        // Write to CacheStorage first; only fall back to IndexedDB if CacheStorage is unavailable (avoids 2x flash I/O)
        let persistedInCache = false;
        const cache = await getCacheStorage();
        if (cache) {
            try {
                const cacheResponse = new Response(blob, {
                    headers: { 'Content-Type': blob.type || 'image/jpeg' },
                });
                await cache.put(rawUrl, cacheResponse);
                persistedInCache = true;
            } catch {
                // Fall back to IndexedDB
            }
        }

        if (!persistedInCache) {
            try {
                const db = await getIdb();
                await new Promise<void>((resolve, reject) => {
                    const tx = db.transaction(IDB_STORE, 'readwrite');
                    const store = tx.objectStore(IDB_STORE);
                    const req = store.put(blob, rawUrl);
                    req.onsuccess = () => resolve();
                    req.onerror = () => reject(req.error);
                });
            } catch {
                // Memory URL fallback
            }
        }

        const objectUrl = URL.createObjectURL(blob);
        setMemoryBlobUrl(rawUrl, objectUrl);
        return objectUrl;
    } catch {
        return rawUrl;
    }
}

const getCachedImagePending = new Map<string, Promise<string | null>>();

export async function getCachedImage(url: string): Promise<string | null> {
    const pending = getCachedImagePending.get(url);
    if (pending) return pending;
    const request = getCachedImageOnce(url).finally(() => getCachedImagePending.delete(url));
    getCachedImagePending.set(url, request);
    return request;
}

async function getCachedImageOnce(url: string): Promise<string | null> {
    const rawUrl = String(url || '').trim();
    if (!rawUrl) return null;
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return rawUrl;

    if (memoryBlobUrlMap.has(rawUrl)) {
        return memoryBlobUrlMap.get(rawUrl)!;
    }

    // 1. Check CacheStorage
    const cache = await getCacheStorage();
    if (cache) {
        try {
            const matched = await cache.match(rawUrl);
            if (matched) {
                const blob = await matched.blob();
                if (blob && blob.size > 0) {
                    const objectUrl = URL.createObjectURL(blob);
                    setMemoryBlobUrl(rawUrl, objectUrl);
                    return objectUrl;
                }
            }
        } catch {
            // Check IndexedDB
        }
    }

    // 2. Check IndexedDB
    try {
        const db = await getIdb();
        const blob = await new Promise<Blob | undefined>((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const store = tx.objectStore(IDB_STORE);
            const req = store.get(rawUrl);
            req.onsuccess = () => resolve(req.result as Blob | undefined);
            req.onerror = () => reject(req.error);
        });

        if (blob && blob.size > 0) {
            const objectUrl = URL.createObjectURL(blob);
            setMemoryBlobUrl(rawUrl, objectUrl);
            return objectUrl;
        }
    } catch {
        // Not found
    }

    return null;
}

export async function prefetchImages(urls: (string | undefined | null)[]): Promise<void> {
    const validUrls = [...new Set(urls.map((u) => String(u || '').trim()).filter(Boolean))];
    const unvisited = validUrls.filter((u) => !memoryBlobUrlMap.has(u) && !u.startsWith('data:') && !u.startsWith('blob:'));

    const BATCH_SIZE = 4;
    for (let i = 0; i < unvisited.length; i += BATCH_SIZE) {
        const batch = unvisited.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map(async (url) => await getCachedImage(url) || cacheImage(url).catch(() => url)));
    }
}

export async function clearOfflineImageCache(): Promise<void> {
    for (const objectUrl of memoryBlobUrlMap.values()) {
        try {
            URL.revokeObjectURL(objectUrl);
        } catch {
            // Ignore revoke errors
        }
    }
    memoryBlobUrlMap.clear();

    if (typeof window !== 'undefined' && 'caches' in window) {
        try {
            await window.caches.delete(CACHE_NAME);
        } catch {
            // Best effort
        }
    }

    try {
        const db = await getIdb();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            const req = tx.objectStore(IDB_STORE).clear();
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    } catch {
        // Best effort
    }
}

export function generateTitlePlaceholder(title: string): string {
    const safeTitle = (title || 'Yorumi')
        .replace(/[<>&"]/g, '')
        .slice(0, 32);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#181922"/>
      <stop offset="100%" stop-color="#0d0e14"/>
    </linearGradient>
  </defs>
  <rect width="300" height="450" fill="url(#g)"/>
  <text x="150" y="228" fill="#71717a" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="600" text-anchor="middle">
    ${safeTitle}
  </text>
</svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
