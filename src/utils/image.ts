import React from 'react';
import { API_BASE, USES_LOCAL_SOURCES } from '../config/api';
import { isNativeMobile, isTauri } from '../platform/runtime';

const IMAGE_PROXY_BASE = `${API_BASE}/image/proxy?url=`;

// Hosts that require Referer/UA spoofing or block direct WebView hotlinking.
// Open CDNs (s4.anilist.co, image.tmdb.org, uploads.mangadex.org, cdn.myanimelist.net)
// stay direct HTTPS so Chromium uses native HTTP/3 + HTTP/2 and persistent HTTP disk cache.
const PROXY_HOST_PATTERNS = [
    /(^|\.)animepahe\./i,
    /(^|\.)pahe\./i,
    /(^|\.)animekai\./i,
    /(^|\.)anikai\./i,
    /(^|\.)allanime\./i,
    /(^|\.)allmanga\./i,
    /(^|\.)wp\.youtube-anime\.com$/i,
    /(^|\.)mangakatana\./i,
    /(^|\.)mkcdn\./i,
    /(^|\.)novelfire\./i,
    /(^|\.)novgo\./i,
    /(^|\.)novelbin\./i,
    /(^|\.)allnovelfull\./i,
    /(^|\.)novelbuddy\./i,
    /(^|\.)novelcool\./i,
    /(^|\.)toonily\./i,
    /(^|\.)manhwaread\./i,
    /(^|\.)gojo\./i,
    /(^|\.)akamaized\.net$/i,
    /(^|\.)hanime-cdn\./i,
    /(^|\.)artworks\.thetvdb\.com$/i,
    /(^|\.)images\.metahub\.space$/i,
    /(^|\.)crunchyroll\.com$/i,
];

export const inferImageReferer = (rawUrl: string): string | undefined => {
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
        if (/animepahe|pahe\./.test(host)) return 'https://animepahe.si/';
        return `${parsed.origin}/`;
    } catch {
        return undefined;
    }
};

export const isProxiedImageUrl = (url?: string | null): boolean => {
    const value = String(url || '').trim();
    return value.includes('yorumi-media.localhost/stream')
        || value.startsWith('yorumi-media://')
        || value.includes('127.0.0.1:18765/proxy')
        || value.includes('/image/proxy?url=');
};

export const getLocalProxyImageUrl = (url?: string | null, explicitReferer?: string): string => {
    const value = String(url || '').trim();
    if (!value || value.startsWith('data:') || value.startsWith('blob:') || isProxiedImageUrl(value)) {
        return value;
    }
    if (!/^https?:\/\//i.test(value)) return value;

    const referer = explicitReferer || inferImageReferer(value) || '';
    const refParam = referer ? `&referer=${encodeURIComponent(referer)}` : '';

    if (isTauri()) {
        const isWinOrAndroid = typeof navigator !== 'undefined' && /Windows|Android/i.test(navigator.userAgent);
        const origin = isWinOrAndroid ? 'http://yorumi-media.localhost' : 'yorumi-media://localhost';
        return `${origin}/stream?url=${encodeURIComponent(value)}${refParam}`;
    }

    if (isNativeMobile()) {
        return `http://127.0.0.1:18765/proxy?url=${encodeURIComponent(value)}${refParam}`;
    }

    if (!USES_LOCAL_SOURCES) {
        return `${IMAGE_PROXY_BASE}${encodeURIComponent(value)}`;
    }

    return value;
};

/**
 * Upgrades known low-resolution thumbnail variants (e.g. AniList 230px /cover/medium/)
 * to crisp high-resolution equivalents (/cover/large/ = 460px) so portrait heroes & cards stay sharp.
 */
export const upgradeCoverUrl = (url?: string | null): string => {
    const value = String(url || '').trim();
    if (!value) return '';
    return value.replace(
        /(\/file\/anilistcdn\/media\/(?:anime|manga)\/cover\/)medium\//i,
        '$1large/'
    );
};

export const getDisplayImageUrl = (url?: string | null): string => {
    const value = upgradeCoverUrl(url);
    if (!value) return '';
    if (value.startsWith('data:') || value.startsWith('blob:') || value.startsWith('/api/') || isProxiedImageUrl(value)) {
        return value;
    }

    try {
        const parsed = new URL(value);
        const shouldProxy = PROXY_HOST_PATTERNS.some((pattern) => pattern.test(parsed.hostname));
        if (!shouldProxy) return value;
        return getLocalProxyImageUrl(value);
    } catch {
        return value;
    }
};

export { getCachedImage, cacheImage, prefetchImages, generateTitlePlaceholder } from '../services/offlineImageCache';

export const handleImageError = (
    event: React.SyntheticEvent<HTMLImageElement, Event>,
    fallbackTitle?: string
) => {
    const img = event.currentTarget;
    const currentSrc = img.currentSrc || img.src || '';
    const lastStageUrl = img.dataset.fallbackStageUrl || '';

    // Reset stage counter if React reused this <img> DOM node for a different URL
    if (lastStageUrl !== currentSrc && img.dataset.fallbackRootUrl !== currentSrc) {
        if (!img.dataset.fallbackRootUrl || (img.dataset.fallbackProxyUrl !== currentSrc && !currentSrc.startsWith('data:'))) {
            img.dataset.fallbackRootUrl = currentSrc;
            img.dataset.fallbackStage = '0';
        }
    }

    const stage = Number(img.dataset.fallbackStage || '0');
    const rootUrl = img.dataset.fallbackRootUrl || currentSrc;

    // Stage 0 -> 1: If direct HTTPS failed, retry once through local Rust/web media proxy
    if (stage === 0 && /^https?:\/\//i.test(rootUrl) && !isProxiedImageUrl(rootUrl)) {
        const proxied = getLocalProxyImageUrl(rootUrl);
        if (proxied && proxied !== rootUrl) {
            img.dataset.fallbackStage = '1';
            img.dataset.fallbackStageUrl = proxied;
            img.dataset.fallbackProxyUrl = proxied;
            img.src = proxied;
            return;
        }
    }

    // Stage 1 -> 2: Try offline cached blob or clean SVG placeholder (never leave broken icon)
    if (stage >= 2) return;
    img.dataset.fallbackStage = '2';

    import('../services/offlineImageCache').then(({ getCachedImage, generateTitlePlaceholder }) => {
        getCachedImage(rootUrl).then((cached) => {
            if (img.dataset.fallbackRootUrl !== rootUrl) return;
            if (cached && cached !== rootUrl && cached !== img.src) {
                img.dataset.fallbackStageUrl = cached;
                img.src = cached;
            } else {
                const placeholder = generateTitlePlaceholder(fallbackTitle || img.alt || 'Yorumi');
                img.dataset.fallbackStageUrl = placeholder;
                img.src = placeholder;
            }
        });
    });
};
