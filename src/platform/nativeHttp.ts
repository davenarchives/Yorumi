import { networkRequest } from './connectivity';
import { CapacitorHttp } from '@capacitor/core';
import { isNativeMobile, isTauri } from './runtime';
import { createLocalMediaProxyUrl } from './localMediaProxy';

const DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.7',
};

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
let novelBinRequestQueue: Promise<void> = Promise.resolve();
let lastNovelBinRequestAt = 0;

const isNovelBinUrl = (url: string) => {
    try {
        return new URL(url).hostname.endsWith('novel-bin.com');
    } catch {
        return false;
    }
};

const isNovelBinAjaxUrl = (url: string) => url.includes('/ajax/');

// Desktop and mobile Tauri requests go through a Rust command: no CORS, full header control.
const tauriFetchText = async (url: string, headers: Record<string, string>): Promise<string> => {
    const { invoke } = await import('@tauri-apps/api/core');
    const isNovelBin = isNovelBinUrl(url);
    const isAjax = isNovelBinAjaxUrl(url);
    const maxAttempts = isNovelBin ? 2 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (isNovelBin && !isAjax) {
            await waitForNovelBinRequestSlot(900);
        }
        try {
            const request = () => invoke<string>('http_fetch_text', { url, headers });
            return await (isNativeMobile() ? networkRequest(request, 12_000) : request());
        } catch (error) {
            const msg = String(error || '');
            if (attempt < maxAttempts - 1 && msg.includes('429')) {
                await sleep(1_400);
                continue;
            }
            throw error;
        }
    }
    throw new Error(`Tauri HTTP exhausted for ${url}`);
};

const tauriFetchPost = async (url: string, data: unknown, headers: Record<string, string>): Promise<string> => {
    const { invoke } = await import('@tauri-apps/api/core');
    const request = () => invoke<string>('http_fetch_post', {
        url,
        body: typeof data === 'string' ? data : JSON.stringify(data),
        headers,
    });
    return isNativeMobile() ? networkRequest(request, 10_000) : request();
};

const waitForNovelBinRequestSlot = async (minIntervalMs = 1_100) => {
    const previous = novelBinRequestQueue;
    let release!: () => void;
    novelBinRequestQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
        const delay = Math.max(0, minIntervalMs - (Date.now() - lastNovelBinRequestAt));
        if (delay) await sleep(delay);
        lastNovelBinRequestAt = Date.now();
    } finally {
        release();
    }
};

const nativeGetWithRetry = async (
    url: string,
    headers: Record<string, string>,
    responseType: 'text' | 'json',
) => {
    const isNovelBin = isNovelBinUrl(url);
    const isAjax = isNovelBinAjaxUrl(url);
    const maxAttempts = isNovelBin ? 2 : 1;
    let response: Awaited<ReturnType<typeof CapacitorHttp.get>> | undefined;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (isNovelBin && !isAjax) await waitForNovelBinRequestSlot(1_100);
        try {
            response = await networkRequest(() => CapacitorHttp.get({
                url,
                headers: { ...DEFAULT_HEADERS, ...headers },
                connectTimeout: 6000,
                readTimeout: 10000,
                responseType,
            }), 12000);
        } catch (error) {
            if (error instanceof DOMException) throw error;
            lastError = error;
            if (attempt === maxAttempts - 1) throw error;
            continue;
        }

        if (response.status !== 429 || attempt === maxAttempts - 1) break;
        await sleep(1_400);
    }

    if (!response && lastError) throw lastError;
    if (!response) throw new Error(`Native HTTP returned no response for ${url}`);
    return response;
};

export const getText = async (url: string, headers: Record<string, string> = {}, options: { probe?: boolean } = {}) => {
    if (isNativeMobile() && !isTauri()) {
        try {
            const response = await nativeGetWithRetry(url, headers, 'text');

            if (response && response.status >= 200 && response.status < 300) {
                if (typeof response.data === 'string') return response.data;
                if (response.data && typeof response.data === 'object') {
                    const wrappedText = (response.data as { data?: unknown; content?: unknown }).data
                        ?? (response.data as { content?: unknown }).content;
                    if (typeof wrappedText === 'string') return wrappedText;
                }
                return String(response.data || '');
            }
            // A guessed title URL frequently does not exist. Repeating that 404
            // through the media proxy stalls the next candidate.
            if (options.probe && response.status === 404) return '';
            if (response?.status === 429) {
                throw new Error(`Native HTTP 429 for ${url}`);
            }
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') throw error;
            if (error instanceof Error && error.message.includes('HTTP 429')) throw error;
            console.warn(`[Native HTTP] Direct request failed for ${url}; retrying through local proxy.`, error);
        }

        const proxiedUrl = await createLocalMediaProxyUrl(url, headers.Referer || headers.referer || '');
        return networkRequest(async signal => {
            const response = await fetch(proxiedUrl, { cache: 'no-store', signal });
            if (!response.ok) throw new Error(`Native proxy HTTP ${response.status} for ${url}`);
            return response.text();
        }, 8000);
    }

    if (isTauri()) {
        return tauriFetchText(url, headers);
    }

    const response = await fetch(url, { headers: { ...DEFAULT_HEADERS, ...headers } });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.text();
};

export const getJson = async <T>(url: string, headers: Record<string, string> = {}): Promise<T> => {
    if (isNativeMobile() && !isTauri()) {
        const response = await nativeGetWithRetry(url, { ...headers, Accept: 'application/json' }, 'json');

        if (response.status < 200 || response.status >= 300) {
            throw new Error(`Native HTTP ${response.status} for ${url}`);
        }

        return (typeof response.data === 'string' ? JSON.parse(response.data) : response.data) as T;
    }

    if (isTauri()) {
        const rawText = await tauriFetchText(url, { ...headers, Accept: 'application/json' });
        return JSON.parse(rawText) as T;
    }

    const response = await fetch(url, {
        headers: { ...DEFAULT_HEADERS, ...headers, Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.json() as Promise<T>;
};

export const postJson = async <T>(url: string, data: unknown, headers: Record<string, string> = {}): Promise<T> => {
    const requestHeaders = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...headers,
    };

    if (isNativeMobile() && !isTauri()) {
        try {
            const response = await networkRequest(() => CapacitorHttp.post({
                url,
                data,
                headers: requestHeaders,
                connectTimeout: 5000,
                readTimeout: 8000,
                responseType: 'json',
            }), 10000);

            if (response.status < 200 || response.status >= 300) {
                throw new Error(`Native HTTP ${response.status} for ${url}`);
            }
            return (typeof response.data === 'string' ? JSON.parse(response.data) : response.data) as T;
        } catch (error) {
            const msg = String(error || '');
            if (error instanceof DOMException && error.name === 'AbortError') throw error;
            if (msg.includes('HTTP 429')) throw error;
            console.warn(`[Native HTTP] Capacitor POST failed for ${url}; falling back to fetch.`, error);
        }
    }

    if (isTauri()) {
        try {
            const rawText = await tauriFetchPost(url, data, requestHeaders);
            return JSON.parse(rawText) as T;
        } catch (error) {
            const msg = String(error || '');
            if (error instanceof DOMException && error.name === 'AbortError') throw error;
            if (msg.includes('HTTP 429')) throw error;
            console.warn(`[Native HTTP] Tauri POST failed for ${url}; falling back to fetch.`, error);
        }
    }

    const post = async (signal?: AbortSignal) => {
        const response = await fetch(url, {
            method: 'POST',
            headers: requestHeaders,
            body: JSON.stringify(data),
            signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
        return response.json() as Promise<T>;
    };
    return isNativeMobile() ? networkRequest(post, 6000) : post();
};
