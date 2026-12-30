import { postJson } from '../nativeHttp';
import { buildYorumiId } from '../../utils/contentIdentity';
import { getDisplayImageUrl } from '../../utils/image';
import type { Anime } from '../../types/anime';
import type { Manga } from '../../types/manga';
import type { LightNovel } from '../../types/ln';

const ANILIST_GRAPHQL_URL = 'https://graphql.anilist.co';
const MANGADEX_API_URL = 'https://api.mangadex.org/manga';

// Shared AniList rate-limit cooldown so search immediately falls back instead of hanging on 429 loops.
let anilistRateLimitedUntil = 0;

export const isAniListRateLimited = (): boolean => Date.now() < anilistRateLimitedUntil;

export const markAniListRateLimited = (retryAfterSec?: number | null): void => {
    const seconds = Number.isFinite(retryAfterSec) && (retryAfterSec ?? 0) > 0
        ? Math.min(45, Math.max(4, Math.ceil(retryAfterSec as number)))
        : 12;
    anilistRateLimitedUntil = Math.max(anilistRateLimitedUntil, Date.now() + seconds * 1000);
};

interface RawUnifiedMedia {
    id: number;
    idMal?: number;
    title?: { english?: string; romaji?: string; native?: string; userPreferred?: string };
    coverImage?: { large?: string; extraLarge?: string };
    bannerImage?: string;
    format?: string;
    episodes?: number;
    duration?: number;
    chapters?: number;
    volumes?: number;
    averageScore?: number;
    popularity?: number;
    status?: string;
    season?: string;
    seasonYear?: number;
    startDate?: { year?: number; month?: number; day?: number };
    countryOfOrigin?: string;
    synonyms?: string[];
    genres?: string[];
    isAdult?: boolean;
    nextAiringEpisode?: { episode?: number; airingAt?: number; timeUntilAiring?: number };
    trailer?: { id?: string; site?: string; thumbnail?: string };
}

export interface UnifiedAniListSearchResult {
    anime: Anime[];
    manga: Manga[];
    ln: LightNovel[];
}

const LEAN_ANIME_FIELDS = `
    id idMal
    title { english romaji native userPreferred }
    coverImage { large extraLarge }
    bannerImage format episodes duration averageScore popularity isAdult status
    season seasonYear startDate { year month day }
    countryOfOrigin synonyms genres
    nextAiringEpisode { episode airingAt timeUntilAiring }
    trailer { id site thumbnail }
`;

const LEAN_READING_FIELDS = `
    id idMal
    title { english romaji native }
    coverImage { large extraLarge }
    bannerImage format chapters volumes averageScore popularity isAdult status
    startDate { year month day }
    countryOfOrigin synonyms genres
`;

const UNIFIED_SEARCH_QUERY = `
    query UnifiedSearch($search: String, $limit: Int!) {
        anime: Page(page: 1, perPage: $limit) {
            media(type: ANIME, search: $search, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
                ${LEAN_ANIME_FIELDS}
            }
        }
        manga: Page(page: 1, perPage: $limit) {
            media(type: MANGA, format_not: NOVEL, search: $search, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
                ${LEAN_READING_FIELDS}
            }
        }
        ln: Page(page: 1, perPage: $limit) {
            media(type: MANGA, format: NOVEL, search: $search, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
                ${LEAN_READING_FIELDS}
            }
        }
    }
`;

const SINGLE_ANIME_QUERY = `
    query SearchAnimeFast($search: String, $limit: Int!) {
        Page(page: 1, perPage: $limit) {
            media(type: ANIME, search: $search, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
                ${LEAN_ANIME_FIELDS}
            }
        }
    }
`;

const SINGLE_MANGA_QUERY = `
    query SearchMangaFast($search: String, $limit: Int!) {
        Page(page: 1, perPage: $limit) {
            media(type: MANGA, format_not: NOVEL, search: $search, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
                ${LEAN_READING_FIELDS}
            }
        }
    }
`;

const SINGLE_LN_QUERY = `
    query SearchLNFast($search: String, $limit: Int!) {
        Page(page: 1, perPage: $limit) {
            media(type: MANGA, format: NOVEL, search: $search, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
                ${LEAN_READING_FIELDS}
            }
        }
    }
`;

const mapLeanAnime = (item: RawUnifiedMedia): Anime => {
    const title = item.title?.english || item.title?.romaji || item.title?.native || item.title?.userPreferred || 'Unknown';
    const largeCover = item.coverImage?.extraLarge || item.coverImage?.large || '';
    const nextEp = item.nextAiringEpisode;
    const seasonStr = typeof item.season === 'string' ? item.season : '';
    const year = item.seasonYear || item.startDate?.year;

    return {
        mal_id: item.idMal || 0,
        id: item.id,
        anilistId: item.id,
        source: 'anilist',
        title,
        title_japanese: item.title?.native,
        title_english: item.title?.english,
        title_romaji: item.title?.romaji,
        synonyms: item.synonyms || [],
        images: {
            jpg: {
                image_url: item.coverImage?.large || largeCover,
                large_image_url: largeCover,
            },
        },
        synopsis: '',
        type: item.format,
        episodes: item.episodes ?? null,
        score: item.averageScore ? item.averageScore / 10 : 0,
        status: item.status,
        duration: item.duration ? `${item.duration} min` : undefined,
        genres: item.genres?.map((name) => ({ name, mal_id: 0 })) || [],
        year,
        season: seasonStr ? seasonStr.toLowerCase() : undefined,
        aired: {
            from: item.startDate?.year ? `${item.startDate.year}-${item.startDate.month || 1}-${item.startDate.day || 1}` : undefined,
            string: year ? `${seasonStr} ${year}`.trim() : undefined,
        },
        anilist_banner_image: item.bannerImage,
        anilist_cover_image: largeCover,
        countryOfOrigin: item.countryOfOrigin,
        nextAiringEpisode: nextEp?.episode
            ? {
                episode: nextEp.episode,
                timeUntilAiring: nextEp.timeUntilAiring ?? (nextEp.airingAt ? nextEp.airingAt - Math.floor(Date.now() / 1000) : 0),
            }
            : undefined,
        latestEpisode: nextEp?.episode ? nextEp.episode - 1 : undefined,
        trailer: item.trailer?.id
            ? { id: item.trailer.id, site: item.trailer.site || 'youtube', thumbnail: item.trailer.thumbnail }
            : undefined,
    } as Anime;
};

const mapLeanManga = (item: RawUnifiedMedia): Manga => {
    const title = item.title?.english || item.title?.romaji || item.title?.native || 'Unknown';
    const largeCover = item.coverImage?.extraLarge || item.coverImage?.large || '';
    return {
        mal_id: item.id,
        id: item.id,
        yorumiId: buildYorumiId('manga', 'anilist', item.id),
        externalIds: { anilist: item.id },
        mappingStatus: 'unresolved',
        title,
        title_english: item.title?.english,
        title_romaji: item.title?.romaji,
        title_native: item.title?.native,
        title_japanese: item.title?.native,
        images: {
            jpg: {
                image_url: item.coverImage?.large || largeCover,
                large_image_url: largeCover,
            },
        },
        synopsis: '',
        bannerImage: item.bannerImage,
        type: item.countryOfOrigin === 'KR' ? 'MANHWA' : item.countryOfOrigin === 'CN' ? 'MANHUA' : (item.format || 'MANGA'),
        chapters: item.chapters ?? null,
        volumes: item.volumes ?? null,
        score: item.averageScore ? item.averageScore / 10 : 0,
        status: item.status,
        genres: item.genres?.map((name) => ({ name, mal_id: 0 })) || [],
        published: {
            string: item.startDate?.year ? String(item.startDate.year) : undefined,
        },
        countryOfOrigin: item.countryOfOrigin,
        synonyms: item.synonyms || [],
    } as Manga;
};

const mapLeanLN = (item: RawUnifiedMedia): LightNovel => {
    const title = item.title?.english || item.title?.romaji || item.title?.native || 'Unknown Title';
    const rawImage = item.coverImage?.extraLarge || item.coverImage?.large || '';
    const image = getDisplayImageUrl(rawImage);
    return {
        id: item.id,
        yorumiId: buildYorumiId('lightNovel', 'anilist', item.id),
        externalIds: { anilist: item.id, mal: item.idMal },
        mappingStatus: 'unresolved',
        editionKind: 'light-novel',
        editionId: `anilist:${item.id}:light-novel`,
        mal_id: item.idMal || item.id,
        title,
        title_english: item.title?.english,
        title_romaji: item.title?.romaji,
        title_native: item.title?.native,
        images: {
            jpg: {
                image_url: image,
                large_image_url: image,
            },
        },
        score: item.averageScore ? item.averageScore / 10 : 0,
        publishedYear: item.startDate?.year || undefined,
        rank: item.popularity || 0,
        status: item.status,
        type: item.format || 'NOVEL',
        countryOfOrigin: item.countryOfOrigin || 'JP',
        chapters: item.chapters ?? null,
        volumes: item.volumes ?? null,
        genres: item.genres?.map((name) => ({ name, mal_id: 0 })) || [],
        synonyms: item.synonyms || [],
        bannerImage: item.bannerImage,
    };
};

/**
 * Direct abortable HTTP/2 fetch to AniList GraphQL (CORS-enabled: Access-Control-Allow-Origin: *).
 * Avoids Rust IPC serialization overhead and cancels cleanly the instant the user keeps typing.
 */
async function postAniListFast<T>(
    query: string,
    variables: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 3800,
): Promise<T> {
    if (isAniListRateLimited()) {
        throw new Error('HTTP 429 AniList rate limited');
    }
    if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
    }

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(ANILIST_GRAPHQL_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify({ query, variables }),
            signal: controller.signal,
        });

        if (response.status === 429) {
            const retryAfter = Number.parseInt(response.headers.get('retry-after') || '', 10);
            markAniListRateLimited(Number.isFinite(retryAfter) ? retryAfter : null);
            throw new Error('HTTP 429 AniList rate limited');
        }
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} from AniList`);
        }

        const payload = (await response.json()) as { data?: T; errors?: Array<{ message?: string }> };
        if (payload.errors?.length) {
            throw new Error(payload.errors.map((e) => e.message || 'AniList error').join('; '));
        }
        if (!payload.data) {
            throw new Error('AniList returned empty data');
        }
        return payload.data;
    } catch (error) {
        if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }
        const msg = String(error || '');
        if (msg.includes('429') || msg.includes('AbortError')) {
            throw error;
        }
        // Only fall back to native postJson for genuine browser transport/CORS errors
        try {
            const fallback = await postJson<{ data?: T; errors?: Array<{ message?: string }> }>(
                ANILIST_GRAPHQL_URL,
                { query, variables },
            );
            if (fallback?.data) return fallback.data;
        } catch (fallbackErr) {
            if (String(fallbackErr || '').includes('429')) {
                markAniListRateLimited(null);
            }
            throw fallbackErr;
        }
        throw error;
    } finally {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
    }
}

const unifiedInFlight = new Map<string, Promise<UnifiedAniListSearchResult>>();

export async function searchUnifiedAniList(
    query: string,
    limit = 8,
    signal?: AbortSignal,
): Promise<UnifiedAniListSearchResult> {
    const trimmed = query.trim();
    if (!trimmed) return { anime: [], manga: [], ln: [] };

    const key = `${trimmed.toLowerCase()}:${limit}`;
    const existing = unifiedInFlight.get(key);
    if (existing && !signal) return existing;

    const task = postAniListFast<{
        anime?: { media?: RawUnifiedMedia[] };
        manga?: { media?: RawUnifiedMedia[] };
        ln?: { media?: RawUnifiedMedia[] };
    }>(UNIFIED_SEARCH_QUERY, { search: trimmed, limit }, signal).then((data) => ({
        anime: (data.anime?.media || []).filter((m) => m.isAdult !== true).map(mapLeanAnime),
        manga: (data.manga?.media || []).filter((m) => m.isAdult !== true).map(mapLeanManga),
        ln: (data.ln?.media || []).filter((m) => m.isAdult !== true).map(mapLeanLN),
    }));

    if (!signal) {
        unifiedInFlight.set(key, task);
        task.finally(() => unifiedInFlight.delete(key)).catch(() => undefined);
    }
    return task;
}

export async function searchAniListSingleGroup(
    group: 'anime' | 'manga' | 'ln',
    query: string,
    limit = 8,
    signal?: AbortSignal,
): Promise<{ anime?: Anime[]; manga?: Manga[]; ln?: LightNovel[] }> {
    const trimmed = query.trim();
    if (!trimmed) return {};
    const gql = group === 'anime' ? SINGLE_ANIME_QUERY : group === 'manga' ? SINGLE_MANGA_QUERY : SINGLE_LN_QUERY;
    const data = await postAniListFast<{ Page?: { media?: RawUnifiedMedia[] } }>(
        gql,
        { search: trimmed, limit },
        signal,
    );
    const media = (data.Page?.media || []).filter((m) => m.isAdult !== true);
    if (group === 'anime') return { anime: media.map(mapLeanAnime) };
    if (group === 'manga') return { manga: media.map(mapLeanManga) };
    return { ln: media.map(mapLeanLN) };
}

interface MangaDexSearchEntry {
    id: string;
    attributes?: {
        title?: Record<string, string>;
        altTitles?: Array<Record<string, string>>;
        originalLanguage?: string;
        year?: number | null;
        status?: string;
        links?: { al?: string; mal?: string };
    };
    relationships?: Array<{
        type?: string;
        attributes?: { fileName?: string };
    }>;
}

/**
 * Fast (~200-350ms) MangaDex fallback when AniList is rate-limited (429) or unavailable.
 * Maps official AniList IDs (`links.al`) directly so clicking opens MangaDetailsPage seamlessly.
 */
export async function searchMangaDexFallback(
    query: string,
    limit = 8,
    signal?: AbortSignal,
    timeoutMs = 2400,
): Promise<Manga[]> {
    const trimmed = query.trim();
    if (!trimmed || signal?.aborted) return [];

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
        const params = new URLSearchParams();
        params.set('title', trimmed);
        params.set('limit', String(Math.min(16, Math.max(limit * 2, 10))));
        params.append('contentRating[]', 'safe');
        params.append('contentRating[]', 'suggestive');
        params.append('includes[]', 'cover_art');

        const res = await fetch(`${MANGADEX_API_URL}?${params.toString()}`, {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
        });
        if (!res.ok) return [];
        const json = (await res.json()) as { data?: MangaDexSearchEntry[] };
        const rows = Array.isArray(json.data) ? json.data : [];

        const mapped: Manga[] = [];
        for (const row of rows) {
            const attrs = row.attributes;
            const alId = Number.parseInt(String(attrs?.links?.al || ''), 10);
            if (!Number.isFinite(alId) || alId <= 0) continue;

            const titleObj = attrs?.title || {};
            const altTitles = Array.isArray(attrs?.altTitles) ? attrs.altTitles : [];
            const altEn = altTitles.find((a) => typeof a.en === 'string' && a.en.trim())?.en?.trim();
            const altJaRo = altTitles.find((a) => typeof a['ja-ro'] === 'string' && a['ja-ro'].trim())?.['ja-ro']?.trim();
            const altKoRo = altTitles.find((a) => typeof a['ko-ro'] === 'string' && a['ko-ro'].trim())?.['ko-ro']?.trim();
            const primaryTitle = titleObj.en || altEn || Object.values(titleObj)[0] || 'Unknown';
            const displayEn = altEn || titleObj.en || primaryTitle;
            const displayRomaji = altJaRo || altKoRo || titleObj['ja-ro'] || titleObj['ko-ro'] || primaryTitle;
            const allSynonyms = altTitles
                .flatMap((entry) => Object.values(entry))
                .filter((val): val is string => typeof val === 'string' && val.trim().length > 0);

            const coverFile = row.relationships?.find((rel) => rel.type === 'cover_art')?.attributes?.fileName;
            const coverUrl = coverFile
                ? getDisplayImageUrl(`https://uploads.mangadex.org/covers/${row.id}/${coverFile}.512.jpg`)
                : '';

            const origLang = String(attrs?.originalLanguage || '').toLowerCase();
            const countryOfOrigin = origLang === 'ko' ? 'KR' : origLang.startsWith('zh') ? 'CN' : 'JP';

            mapped.push({
                mal_id: alId,
                id: alId,
                yorumiId: buildYorumiId('manga', 'anilist', alId),
                externalIds: { anilist: alId },
                mappingStatus: 'unresolved',
                title: displayEn,
                title_english: displayEn,
                title_romaji: displayRomaji,
                images: {
                    jpg: {
                        image_url: coverUrl,
                        large_image_url: coverUrl,
                    },
                },
                synopsis: '',
                type: countryOfOrigin === 'KR' ? 'MANHWA' : countryOfOrigin === 'CN' ? 'MANHUA' : 'MANGA',
                chapters: null,
                volumes: null,
                score: 0,
                status: attrs?.status ? attrs.status.toUpperCase() : 'UNKNOWN',
                genres: [],
                published: {
                    string: attrs?.year ? String(attrs.year) : undefined,
                },
                countryOfOrigin,
                synonyms: [primaryTitle, ...allSynonyms],
            } as Manga);

            if (mapped.length >= limit) break;
        }
        return mapped;
    } catch {
        return [];
    } finally {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
    }
}
