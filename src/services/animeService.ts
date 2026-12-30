import { getHomeSeason } from '../utils/animeSeason';
// API Service for Anime operations - TMDB catalog with legacy AniList ID resolution
import axios from "axios";
import type { Anime } from "../types/anime";
import { API_BASE, USES_LOCAL_SOURCES } from "../config/api";
import { getLocalMiruroStreams } from "../platform/sources/miruro";
import { getLocalHiAnimeStreams } from "../platform/sources/hianime";
import type { StudioSort, AnimeBrowseOptions } from '../platform/sources/anilistAnime';
import { getLocalAllMangaLatestUpdates } from "../platform/sources/allmangaAnime";
import {
    browseLocalAniListAnime,
    getLocalAniListAnimeDetails,
    getLocalAniListDailyTrendingAnime,
    getLocalAniListAnimeHome,
    getLocalAniListAnimePage,
    getLocalAniListAnimeSeasonChain,
    getLocalAniListStudioPage,
    getLocalAniListTop100Anime,
    getLocalAniListExtendedSections,
} from "../platform/sources/anilistAnime";
import { downloadService, type DownloadedEpisode, isDownloadAnimeIdMatch, isDownloadTitleMatch } from "./downloadService";
import { getDisplayImageUrl } from "../utils/image";
import { isSupportedScraperSessionId, parseAnimeRouteId } from "../utils/animeNavigation";
import { setLocalStorageWithCleanup } from "../utils/localStorageQuota";
import { tmdbService, type TmdbSearchResult } from "./tmdbService";

const apiClient = axios.create({
    baseURL: API_BASE,
    timeout: 12000,
});

const API_ORIGIN = API_BASE.replace(/\/+$/, '').replace(/\/api$/i, '');
const normalizeProxyUrl = (url?: string) => {
    if (!url || typeof url !== 'string') return url;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('/api/')) return `${API_ORIGIN}${url}`;
    return url;
};
const isKwikUrl = (url?: string) => /^https?:\/\/([^/]+\.)?kwik\./i.test(String(url || ''));
const normalizeStreamUrl = (item: { url?: string; server?: string }) => {
    const url = normalizeProxyUrl(item?.url);
    const server = String(item?.server || '').trim().toLowerCase();
    if (String(url || '').includes('/api/scraper/embed')) return url;
    if (server === 'kwik' || isKwikUrl(url)) {
        return `${API_ORIGIN}/api/scraper/embed?url=${encodeURIComponent(String(url || ''))}`;
    }
    return url;
};
const extractScraperIdFromLink = (link?: string) => {
    const raw = String(link || '').trim();
    if (!raw) return '';
    return raw
        .replace(/^https?:\/\/[^/]+/i, '')
        .replace(/^\/+/, '')
        .split('?')[0]
        .trim();
};
const extractAniKaiScraperId = (value?: string) => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    return raw
        .replace(/^https?:\/\/[^/]+/i, '')
        .replace(/^\/+/, '')
        .replace(/^watch\//i, '')
        .replace(/^\/watch\//i, '')
        .split('?')[0]
        .trim();
};
const extractAnimePaheSession = (value: unknown) => {
    const raw = String(value || '').trim();
    const normalized = raw.startsWith('s:') ? raw.slice(2) : raw;
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized)
        ? normalized
        : '';
};
const extractSupportedScraperSession = (value: unknown) => {
    const raw = String(value || '').trim();
    const normalized = raw
        .replace(/^s:/i, '')
        .replace(/^https?:\/\/[^/]+/i, '')
        .replace(/^\/+/, '')
        .replace(/^watch\//i, '')
        .split(/[?#]/)[0]
        .trim();
    return isSupportedScraperSessionId(normalized) ? normalized : '';
};
const getExpectedEpisodeCount = (anime?: Partial<Anime> | null) => {
    const latestEpisode = Number(anime?.latestEpisode || 0);
    if (latestEpisode > 0) return latestEpisode;

    const status = String(anime?.status || '').toUpperCase();
    if (status === 'RELEASING') return 0;

    return Number(anime?.episodes || 0);
};
type LatestUpdatesResult = { data: Anime[] };
type LatestUpdatesPageResult = {
    data: Anime[];
    pagination: {
        last_visible_page: number;
        current_page: number;
        has_next_page: boolean;
    };
};
const hasSufficientEpisodePayload = (anime: Partial<Anime> | null | undefined, payload: any) => {
    const episodes = Array.isArray(payload?.episodes) ? payload.episodes : [];
    if (episodes.length === 0) return false;
    const expectedEpisodes = getExpectedEpisodeCount(anime);
    if (expectedEpisodes > 0 && episodes.length < expectedEpisodes) return false;
    return true;
};

export function parseStudios(studiosInput: any): { name: string; mal_id: number }[] {
    if (!studiosInput) return [];
    if (typeof studiosInput === 'object' && !Array.isArray(studiosInput)) {
        const edges = Array.isArray(studiosInput.edges) ? studiosInput.edges : [];
        if (edges.length > 0) {
            const mainEdges = edges.filter((e: any) => e.isMain);
            const targetEdges = mainEdges.length > 0 ? mainEdges : edges;
            return targetEdges.map((e: any) => ({
                name: String(e?.node?.name || '').trim(),
                mal_id: 0
            })).filter((s: any) => Boolean(s.name) && s.name !== 'undefined');
        }
        const nodes = Array.isArray(studiosInput.nodes) ? studiosInput.nodes : [];
        if (nodes.length > 0) {
            return nodes.map((s: any) => ({
                name: typeof s === 'string' ? s.trim() : String(s?.name || '').trim(),
                mal_id: 0
            })).filter((s: any) => Boolean(s.name) && s.name !== 'undefined');
        }
    }
    if (Array.isArray(studiosInput)) {
        return studiosInput.map((s) => {
            if (typeof s === 'string') return { name: s.trim(), mal_id: 0 };
            if (s && typeof s === 'object') {
                const name = String(s.name || s.node?.name || '').trim();
                return { name, mal_id: Number(s.mal_id || 0) };
            }
            return { name: String(s || '').trim(), mal_id: 0 };
        }).filter((s) => Boolean(s.name) && s.name !== 'undefined');
    }
    if (typeof studiosInput === 'string') {
        return [{ name: studiosInput.trim(), mal_id: 0 }];
    }
    return [];
}

// Helper to map AniList response to our Anime interface format
const mapAnilistToAnime = (item: any): Anime => {
    let extractedTitle = 'Unknown';
    if (typeof item.title === 'string') {
        extractedTitle = item.title;
    } else if (item.title && typeof item.title === 'object') {
        extractedTitle = item.title.english || item.title.romaji || item.title.native || item.title.userPreferred || 'Unknown';
    }

    const anilistId = Number(item.anilistId || item.aniListId || item.id || 0);

    return {
        mal_id: item.idMal || 0,
        id: anilistId > 0 ? anilistId : undefined,
        anilistId: anilistId > 0 ? anilistId : undefined,
        tmdbId: Number(item.tmdbId || 0) || undefined,
        source: item.source === 'tmdb' ? 'tmdb' : 'anilist',
        title: extractedTitle,
        title_japanese: item.title?.native,
        title_english: item.title?.english,
        title_romaji: item.title?.romaji,
        synonyms: item.synonyms || [],
        images: {
            jpg: {
                image_url: item.coverImage?.large || '',
                large_image_url: item.coverImage?.extraLarge || item.coverImage?.large || ''
            }
        },
        synopsis: item.description?.replace(/<[^>]*>/g, '') || '', // Strip HTML tags
        type: item.format,
        episodes: item.episodes,
        score: item.averageScore ? item.averageScore / 10 : 0,
        status: item.status,
        duration: item.duration ? `${item.duration} min` : undefined,
        rating: item.isAdult ? 'R+ - Mild Nudity' : undefined,
        genres: item.genres?.map((g: string) => ({ name: g, mal_id: 0 })) || [],
        studios: parseStudios(item.studios || item.anilist?.studios),
        year: item.seasonYear || item.startDate?.year || item.season?.year,
        season: typeof item.season === 'string' ? item.season.toLowerCase() : item.season?.quarter?.toLowerCase(),
        aired: {
            from: item.startDate ? `${item.startDate.year}-${item.startDate.month}-${item.startDate.day}` : undefined,
            to: item.endDate ? `${item.endDate.year}-${item.endDate.month}-${item.endDate.day}` : undefined,
            string: item.startDate?.year ? `${typeof item.season === 'string' ? item.season : (item.season?.quarter || '')} ${item.startDate.year}`.trim() : undefined
        },
        anilist_banner_image: item.bannerImage,
        anilist_cover_image: item.coverImage?.extraLarge || item.coverImage?.large,
        countryOfOrigin: item.countryOfOrigin,
        nextAiringEpisode: (item.nextAiringEpisode || item.anilist?.nextAiringEpisode) ? {
            episode: (item.nextAiringEpisode || item.anilist?.nextAiringEpisode).episode,
            timeUntilAiring: (item.nextAiringEpisode || item.anilist?.nextAiringEpisode).timeUntilAiring ?? ((item.nextAiringEpisode || item.anilist?.nextAiringEpisode).airingAt ? (item.nextAiringEpisode || item.anilist?.nextAiringEpisode).airingAt - Math.floor(Date.now() / 1000) : 0)
        } : undefined,
        // For ongoing anime, latest episode = next airing episode - 1
        latestEpisode: (item.nextAiringEpisode || item.anilist?.nextAiringEpisode) ? (item.nextAiringEpisode || item.anilist?.nextAiringEpisode).episode - 1 : undefined,
        characters: item.characters, // Pass through the characters object directly as logic is handled in component or matches structure
        trailer: item.trailer ? {
            id: item.trailer.id,
            site: item.trailer.site,
            thumbnail: item.trailer.thumbnail
        } : undefined,
        scraperId: extractSupportedScraperSession(item.scraperId) || undefined,
        episodeMetadata: item.streamingEpisodes?.map((e: any) => ({
            title: e.title,
            thumbnail: e.thumbnail,
            url: e.url,
            site: e.site
        })) || [],
        relations: item.relations, // Map relations
        recommendations: item.recommendations, // Map recommendations
        seasonChain: Array.isArray(item.seasonChain)
            ? item.seasonChain.map((season: any) => mapAnilistToAnime({ ...season, seasonChain: undefined }))
            : undefined,
    };
};

// Helper to map Scraper response to our Anime interface format
const mapScraperToAnime = (item: any) => {
    const score = typeof item.score === 'number' ? item.score : parseFloat(item.score || '0');
    const year = typeof item.year === 'number' ? item.year : parseInt(item.year || '', 10);
    const episodes = typeof item.episodes === 'number' ? item.episodes : parseInt(item.episodes || '', 10);
    const image = getDisplayImageUrl(item.poster || item.image || '');
    const cleanTitle = typeof item.title === 'string' ? item.title.split('<note-split>')[0].trim() : 'Unknown';
    return {
        mal_id: 0,
        id: 0,
        scraperId: item.session || item.scraperId || item.id,
        title: cleanTitle,
        title_english: cleanTitle,
        title_romaji: cleanTitle,
        images: {
            jpg: {
                image_url: image,
                large_image_url: image
            }
        },
        synopsis: '',
        type: item.type || 'TV',
        episodes: Number.isFinite(episodes) ? episodes : null,
        score: Number.isFinite(score) ? score : 0,
        status: item.status || 'Unknown',
        genres: [],
        studios: [],
        year: Number.isFinite(year) ? year : undefined,
        aired: {
            string: Number.isFinite(year) ? String(year) : ''
        }
    };
};

const mapTopTenItemToAnime = (item: any, index: number): Anime => {
    const anime = item?.images?.jpg && typeof item?.title === 'string'
        ? ({ ...item } as Anime)
        : (mapAnilistToAnime(item || {}) as Anime);
    anime.studios = parseStudios(item.studios || item.anilist?.studios || anime.studios);
    const score = typeof item.score === 'number' ? item.score : parseFloat(item.score || '0');
    if (item.poster) {
        const posterUrl = getDisplayImageUrl(item.poster);
        anime.images.jpg.image_url = posterUrl;
        anime.images.jpg.large_image_url = posterUrl;
        anime.anilist_cover_image = posterUrl;
    }
    if (!item.anilist && !item.id) {
        const fallbackId = parseInt(item.dataId || '', 10) || 0;
        anime.id = fallbackId || anime.id || 0;
        anime.mal_id = fallbackId || anime.mal_id || 0;
        anime.title = (typeof item.title === 'string' ? item.title : undefined) || anime.title;
        anime.type = anime.type || 'TV';
        anime.episodes = anime.episodes ?? (item.sub || null);
    }
    anime.score = Number.isFinite(score) && score > 0 ? score : anime.score || 0;
    anime.rating = item.rating || anime.rating;
    if (!anime.mal_id) {
        anime.mal_id = (parseInt(item.dataId || '', 10) || 0) || (index + 1);
    }
    if (item.sub && !anime.latestEpisode) {
        anime.latestEpisode = item.sub;
    }
    if (item.episodes !== undefined && item.episodes !== null && !anime.episodes) {
        anime.episodes = item.episodes;
    }
    if (item.latestEpisode !== undefined && item.latestEpisode !== null && !anime.latestEpisode) {
        anime.latestEpisode = item.latestEpisode;
    }
    if (item.scraperId) {
        anime.scraperId = item.scraperId;
    }
    return anime;
};

const mapLatestUpdateItemToAnime = (item: any): Anime => {
    const anime = item?.id || item?.title
        ? (mapAnilistToAnime(item) as Anime)
        : item?.anilist
            ? (mapAnilistToAnime(item.anilist) as Anime)
            : (mapScraperToAnime(item) as Anime);

    if (item.poster && !item?.anilist) {
        const posterUrl = getDisplayImageUrl(item.poster);
        anime.images.jpg.image_url = posterUrl;
        anime.images.jpg.large_image_url = posterUrl;
        anime.anilist_cover_image = posterUrl;
    }

    if (typeof item.title === 'string') {
        const cleanTitle = item.title.split('<note-split>')[0].trim();
        anime.title = cleanTitle || anime.title;
        anime.title_english = anime.title_english || cleanTitle;
    }
    const cleanJname = item.jname ? item.jname.split('<note-split>')[0].trim() : '';
    anime.title_romaji = cleanJname || anime.title_romaji;
    anime.type = item.type || anime.type || 'TV';
    anime.duration = item.duration || anime.duration;
    const latestImage = item.image || item.snapshot || item.poster;
    if (latestImage) {
        anime.episodeMetadata = [{
            title: item.episodeTitle || `Episode ${item.latestEpisode || item.sub || ''}`.trim(),
            thumbnail: getDisplayImageUrl(latestImage),
            url: item.url || item.link || '',
            site: 'latest',
        }];
    }
    const genericScraperId =
        String(item.scraperId || '').trim() ||
        extractAniKaiScraperId(item.link) ||
        extractAniKaiScraperId(String(anime.scraperId || ''));
    const animePaheSession =
        extractAnimePaheSession(item.animePaheSession) ||
        extractAnimePaheSession(item.animepaheSession) ||
        extractAnimePaheSession(genericScraperId) ||
        extractAnimePaheSession(extractScraperIdFromLink(item.link)) ||
        extractAnimePaheSession(anime.scraperId);
    if (animePaheSession) {
        anime.scraperId = animePaheSession;
    } else if (genericScraperId) {
        anime.scraperId = genericScraperId;
    } else {
        delete anime.scraperId;
    }

    if (item.latestEpisode && !anime.latestEpisode) {
        anime.latestEpisode = item.latestEpisode;
    }
    if (item.sub && !anime.latestEpisode) {
        anime.latestEpisode = item.sub;
    }

    const resolvedAniListId = Number(item.anilistId || item.aniListId || item.anilist?.id || item.id || 0);
    const resolvedMalId = Number(item.mal_id || item.id || 0);

    if (resolvedAniListId > 0) {
        anime.id = resolvedAniListId;
        anime.anilistId = resolvedAniListId;
        anime.source = 'anilist';
    }
    if (!anime.mal_id && resolvedMalId > 0) {
        anime.mal_id = resolvedMalId;
    }

    return anime;
};

const isDeadLatestUpdateImage = (value: unknown): boolean => {
    const raw = String(value || '').trim();
    if (!raw) return true;
    const decoded = (() => {
        try {
            return decodeURIComponent(raw);
        } catch {
            return raw;
        }
    })();
    return /\/mcovers\/a_tbs\/dhw\//i.test(decoded);
};

const hasUsableLatestUpdateSourceImage = (item: any): boolean => {
    if (item?.anilist?.coverImage?.large || item?.anilist?.coverImage?.extraLarge) return true;
    const image = item?.poster || item?.image || item?.snapshot || item?.banner;
    return !isDeadLatestUpdateImage(image);
};

const hasUsableLatestUpdateAnimeImage = (anime: Anime): boolean => {
    const image = anime.images?.jpg?.large_image_url || anime.images?.jpg?.image_url || anime.anilist_cover_image;
    return !isDeadLatestUpdateImage(image);
};

const hasAvailableEpisodes = (anime: Anime) => {
    const latestEpisode = Number(anime.latestEpisode || 0);
    const totalEpisodes = Number(anime.episodes || 0);
    return latestEpisode > 0 || totalEpisodes > 0;
};

const isReleasedTrendingAnime = (anime: Anime) => {
    const status = String(anime.status || '').toUpperCase();
    if (status === 'NOT_YET_RELEASED') return false;
    if (status === 'RELEASING' || status === 'FINISHED' || status === 'COMPLETED' || status === 'CURRENT') return true;
    return hasAvailableEpisodes(anime);
};

// Simple in-memory cache
const cache = new Map<string, { data: any, timestamp: number }>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const DETAIL_CACHE_TTL = 15 * 60 * 1000; // 15 minutes for anime details + episodes
const streamCache = new Map<string, { data: any, timestamp: number }>();
const STREAM_CACHE_TTL = 4 * 60 * 1000; // Signed provider URLs expire quickly.
const mappingCache = new Map<string, string>();
const scraperSearchCache = new Map<string, { data: any[]; timestamp: number }>();
const SCRAPER_SEARCH_TTL = 5 * 60 * 1000;
const AZ_LIST_CACHE_TTL = 10 * 60 * 1000;
const PERSISTED_CACHE_PREFIX = 'yorumi_api_cache_v11';
const STREAM_CACHE_VERSION = 'v28';
const PERSISTED_STREAM_CACHE_PREFIX = `yorumi_stream_cache_${STREAM_CACHE_VERSION}`;

const readPersistedCache = (key: string, ttl: number) => {
    try {
        const raw = localStorage.getItem(`${PERSISTED_CACHE_PREFIX}:${key}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { data: any; timestamp: number };
        if (!parsed || typeof parsed.timestamp !== 'number') return null;
        const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
        if (!isOffline && ttl !== Infinity && Date.now() - parsed.timestamp > ttl) {
            return null;
        }
        return parsed.data;
    } catch {
        return null;
    }
};

const writePersistedCache = (key: string, data: any, timestamp: number) => {
    try {
        setLocalStorageWithCleanup(
            `${PERSISTED_CACHE_PREFIX}:${key}`,
            JSON.stringify({ data, timestamp })
        );
    } catch {
        // Ignore quota/storage errors.
    }
};

const getCached = (key: string, customTtl?: number) => {
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (cache.has(key)) {
        const entry = cache.get(key)!;
        const ttl = customTtl ?? CACHE_TTL;
        if (isOffline || ttl === Infinity || Date.now() - entry.timestamp < ttl) {
            return entry.data;
        }
    }
    const persisted = readPersistedCache(key, isOffline ? Infinity : (customTtl ?? CACHE_TTL));
    if (persisted) {
        cache.set(key, { data: persisted, timestamp: Date.now() });
        return persisted;
    }
    return null;
};

const setCache = (key: string, data: any, _customTtl?: number) => {
    const timestamp = Date.now();
    cache.set(key, { data, timestamp });
    writePersistedCache(key, data, timestamp);
};

const clearCacheEntry = (key: string) => {
    cache.delete(key);
    try {
        localStorage.removeItem(`${PERSISTED_CACHE_PREFIX}:${key}`);
    } catch {
        // Ignore storage errors.
    }
};
const getStaleCached = (key: string) => {
    if (cache.has(key)) {
        return cache.get(key)!.data;
    }
    try {
        const raw = localStorage.getItem(`${PERSISTED_CACHE_PREFIX}:${key}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { data: any; timestamp: number };
        return parsed?.data ?? null;
    } catch {
        return null;
    }
};

const getCachedStream = (key: string) => {
    if (streamCache.has(key)) {
        const entry = streamCache.get(key)!;
        if (Date.now() - entry.timestamp < STREAM_CACHE_TTL) {
            return entry.data;
        }
        streamCache.delete(key);
    }
    try {
        const raw = sessionStorage.getItem(`${PERSISTED_STREAM_CACHE_PREFIX}:${key}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { data: any; timestamp: number };
        if (!parsed || typeof parsed.timestamp !== 'number') return null;
        if (Date.now() - parsed.timestamp >= STREAM_CACHE_TTL) {
            sessionStorage.removeItem(`${PERSISTED_STREAM_CACHE_PREFIX}:${key}`);
            return null;
        }
        streamCache.set(key, { data: parsed.data, timestamp: parsed.timestamp });
        return parsed.data;
    } catch {
        return null;
    }
    return null;
};

const setCachedStream = (key: string, data: any) => {
    const timestamp = Date.now();
    streamCache.set(key, { data, timestamp });
    try {
        sessionStorage.setItem(
            `${PERSISTED_STREAM_CACHE_PREFIX}:${key}`,
            JSON.stringify({ data, timestamp })
        );
    } catch {
        // Ignore storage quota issues.
    }
};

const clearCachedStream = (key: string) => {
    streamCache.delete(key);
    try {
        sessionStorage.removeItem(`${PERSISTED_STREAM_CACHE_PREFIX}:${key}`);
    } catch {
        // Ignore storage errors.
    }
};

const getDetailsIdentityCachePart = (id: number | string) => {
    const ref = parseAnimeRouteId(id);
    return ref ? `${ref.source}:${ref.id}` : String(id);
};

const mapTmdbSearchResultToAnime = (item: TmdbSearchResult): Anime => {
    const isMovie = item.media_type === 'movie';
    const date = item.release_date || item.first_air_date || '';
    const year = Number(date.slice(0, 4)) || undefined;
    const title = item.name || item.title || item.original_name || item.original_title || 'Unknown';
    const originalTitle = item.original_name || item.original_title || title;
    return {
        id: 0,
        mal_id: 0,
        tmdbId: item.id,
        source: 'tmdb',
        title,
        title_english: item.name || item.title || title,
        title_romaji: originalTitle,
        title_japanese: originalTitle,
        images: {
            jpg: {
                image_url: tmdbService.imgUrl(item.poster_path, 'w500'),
                large_image_url: tmdbService.imgUrl(item.poster_path, 'w780'),
            },
        },
        anilist_banner_image: tmdbService.imgUrl(item.backdrop_path, 'w1280'),
        synopsis: item.overview || '',
        score: item.vote_average ? Math.round(item.vote_average * 10) / 10 : 0,
        status: 'UNKNOWN',
        type: isMovie ? 'MOVIE' : 'TV',
        episodes: isMovie ? 1 : null,
        year,
        aired: { from: date || undefined, string: year ? String(year) : undefined },
        genres: [],
        studios: [],
        anilist_cover_image: tmdbService.imgUrl(item.poster_path, 'w780'),
        countryOfOrigin: item.origin_country?.[0] || (item.original_language === 'ja' ? 'JP' : undefined),
    };
};

const buildTmdbPageResult = (items: TmdbSearchResult[], page: number, limit: number) => {
    const data = items.filter(tmdbService.isAnimeContent).slice(0, limit).map(mapTmdbSearchResultToAnime);
    return {
        data,
        pagination: {
            last_visible_page: page + (data.length >= limit ? 1 : 0),
            current_page: page,
            has_next_page: data.length >= limit,
        },
    };
};

const TMDB_ANIME_GENRES: Record<string, number> = {
    action: 10759,
    adventure: 10759,
    comedy: 35,
    drama: 18,
    fantasy: 10765,
    'sci-fi': 10765,
    'science fiction': 10765,
    mystery: 9648,
    romance: 18,
    horror: 27,
    thriller: 9648,
    supernatural: 10765,
    sports: 10759,
    music: 35,
};
const getAnimeDetailsCacheKey = (id: number | string) => `anime-details:v12:${getDetailsIdentityCachePart(id)}`;
const getAnimeDetailsFastCacheKey = (id: number | string) => `anime-details-fast:v21:${getDetailsIdentityCachePart(id)}`;
const normalizeStreamLookupPart = (value: unknown) =>
    String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');

const getStreamLookupCacheScope = (options?: {
    provider?: string;
    title?: string;
    titles?: string[];
    year?: string | number;
    format?: string;
    anilistId?: number;
    malId?: number;
}) => {
    const provider = String(options?.provider || '').trim().toLowerCase();
    const format = String(options?.format || '').trim().toUpperCase();

    const titleParts = [
        options?.title,
        ...(Array.isArray(options?.titles) ? options.titles : []),
    ]
        .map(normalizeStreamLookupPart)
        .filter(Boolean);

    return [
        provider,
        normalizeStreamLookupPart(options?.anilistId),
        normalizeStreamLookupPart(options?.malId),
        ...Array.from(new Set(titleParts)),
        normalizeStreamLookupPart(options?.year),
        normalizeStreamLookupPart(format),
    ]
        .filter(Boolean)
        .join(':');
};

const getStreamCacheKey = (animeSession: string, episodeSession: string, provider = 'auto') =>
    `streams:${STREAM_CACHE_VERSION}:${provider}:${animeSession}:${episodeSession}`;
const isAnimePaheOnlyStream = (item: any) => {
    const provider = String(item?.provider || '').trim().toLowerCase();
    return !provider || provider === 'animepahe';
};
const normalizeAZListLetter = (letter: string) => {
    const rawLetter = String(letter || 'All').trim();
    if (!rawLetter || rawLetter.toLowerCase() === 'all') {
        return 'All';
    }
    if (rawLetter === '#') {
        return '#';
    }
    return rawLetter.toUpperCase();
};
const fetchJsonWithTimeout = async (url: string, init: RequestInit = {}, timeoutMs = 2500) => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        return res;
    } finally {
        window.clearTimeout(timeoutId);
    }
};

// Track in-flight requests to prevent duplicates
const inFlightRequests = new Map<string, Promise<any>>();
const shouldUseDirectTmdb = () => USES_LOCAL_SOURCES || tmdbService.hasToken();

type HomeBundleSections = Partial<Record<
    'spotlightAnime' | 'latestUpdates' | 'trendingAnime' | 'popularSeason' | 'popularMonth'
    | 'topAnime' | 'topTenToday' | 'topTenWeek' | 'topTenMonth',
    unknown
>>;
const HOME_BUNDLE_SECTION_KEYS = [
    'spotlightAnime',
    'trendingAnime',
    'popularSeason',
    'popularMonth',
    'topAnime',
    'topTenToday',
    'topTenWeek',
    'topTenMonth',
] as const;

const hasCompleteHomeBundle = (value: unknown) => {
    if (!value || typeof value !== 'object') return false;
    const bundle = value as HomeBundleSections;
    return HOME_BUNDLE_SECTION_KEYS.every((key) => {
        const section = bundle[key];
        return Array.isArray(section) && section.length >= (key === 'trendingAnime' ? 10 : 1);
    });
};

export const animeService = {
    async getDailyTrendingAnime(): Promise<Anime[]> {
        const cacheKey = 'anilist-daily-trends-v1';
        const cached = getCached(cacheKey, 10 * 60 * 1000) as Anime[] | null;
        if (cached?.length) return cached;
        const pending = inFlightRequests.get(cacheKey);
        if (pending) return pending;
        const request = (async () => {
            const anime = (await getLocalAniListDailyTrendingAnime()).map(mapAnilistToAnime);
            if (anime.length > 0) setCache(cacheKey, anime, 10 * 60 * 1000);
            return anime;
        })().finally(() => inFlightRequests.delete(cacheKey));
        inFlightRequests.set(cacheKey, request);
        return request;
    },
    async getTmdbTrendingNow(): Promise<Anime[]> {
        const cacheKey = 'tmdb-trending-now-v1';
        const cached = getCached(cacheKey, 10 * 60 * 1000) as Anime[] | null;
        if (cached?.length) return cached;
        const pending = inFlightRequests.get(cacheKey);
        if (pending) return pending;
        const request = (async () => {
            const anime = (await tmdbService.getDailyTrendingAnime(24)).map(mapTmdbSearchResultToAnime);
            if (anime.length > 0) setCache(cacheKey, anime, 10 * 60 * 1000);
            return anime;
        })().finally(() => inFlightRequests.delete(cacheKey));
        inFlightRequests.set(cacheKey, request);
        return request;
    },
    async getStudioAnime(name: string, page = 1, sort: StudioSort = 'topRated', studioId?: number) {
        const cacheKey = `studio-anime-v1:${studioId ? `id-${studioId}` : name.toLowerCase()}:${page}:${sort}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const promise = (async () => {
            try {
                const result = await getLocalAniListStudioPage(name, page, sort, studioId);
                const mapped = { ...result, media: result.media.map(mapAnilistToAnime) };
                if (mapped.media.length > 0) {
                    setCache(cacheKey, mapped, DETAIL_CACHE_TTL);
                }
                return mapped;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, promise);
        return promise;
    },
    async browseAnime(options: AnimeBrowseOptions): Promise<{
        media: Anime[];
        pageInfo: { currentPage: number; lastPage: number; hasNextPage: boolean; total: number };
    }> {
        const cacheKey = `browse-anime-v1:${JSON.stringify(options)}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached as { media: Anime[]; pageInfo: { currentPage: number; lastPage: number; hasNextPage: boolean; total: number } };

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const promise = (async () => {
            try {
                const result = await browseLocalAniListAnime(options);
                const mapped = {
                    pageInfo: result.pageInfo,
                    media: result.media.map(mapAnilistToAnime),
                };
                if (mapped.media.length > 0) {
                    setCache(cacheKey, mapped, DETAIL_CACHE_TTL);
                }
                return mapped;
            } catch (err) {
                const hasNarrowFilters = Boolean(
                    options.genre || options.genres?.length || options.tag || options.format || options.season || options.seasonYear || options.minScore
                );
                if (!hasNarrowFilters) {
                    const pageNum = options.page ?? 1;
                    const perPageNum = options.perPage ?? 24;
                    const sortStr = (options.sort || []).join(',');
                    try {
                        let fallbackList: Anime[] = [];
                        if (sortStr.includes('SCORE_DESC')) {
                            const top100 = await this.getTop100Anime();
                            const start = (pageNum - 1) * perPageNum;
                            fallbackList = top100.slice(start, start + perPageNum);
                        } else if (options.status === 'RELEASING') {
                            const res = await this.getPopularThisSeason(pageNum, perPageNum);
                            fallbackList = res.data || [];
                        } else if (sortStr.startsWith('POPULARITY_DESC')) {
                            const res = await this.getTopAnime(pageNum);
                            fallbackList = res.data || [];
                        } else {
                            const res = await this.getTrendingAnime(pageNum, perPageNum);
                            fallbackList = res.data || [];
                        }
                        if (fallbackList.length > 0) {
                            return {
                                media: fallbackList,
                                pageInfo: {
                                    currentPage: pageNum,
                                    lastPage: pageNum + 1,
                                    hasNextPage: fallbackList.length >= perPageNum,
                                    total: fallbackList.length,
                                },
                            };
                        }
                    } catch {
                        // fall through to original error
                    }
                }
                throw err;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, promise);
        return promise;
    },
    peekAnimeDetailsCache(id: number | string) {
        return getCached(getAnimeDetailsCacheKey(id), DETAIL_CACHE_TTL);
    },

    peekAnimeDetailsFastCache(id: number | string) {
        return getCached(getAnimeDetailsFastCacheKey(id), DETAIL_CACHE_TTL);
    },

    async getHomeFastData(refresh = false) {
        const current = getHomeSeason();
        const cacheKey = `home-fast-data-v45-${current.key}`;
        const cached = refresh ? undefined : getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                let payload: any = null;
                if (USES_LOCAL_SOURCES) {
                    payload = { ...await getLocalAniListAnimeHome(), latestEpisodes: [] };
                } else {
                    try {
                        const [res, extended] = await Promise.all([
                            fetchJsonWithTimeout(`${API_BASE}/anilist/home-fast`, {}, 6000),
                            getLocalAniListExtendedSections().catch(() => null),
                        ]);
                        if (!res.ok) {
                            throw new Error(`Failed to fetch fast AniList home data: ${res.statusText}`);
                        }
                        const basePayload = await res.json();
                        payload = { ...basePayload, ...(extended || {}) };
                    } catch {
                        payload = { ...await getLocalAniListAnimeHome(), latestEpisodes: [] };
                    }
                }

                const spotlightAnime = Array.isArray(payload?.spotlight)
                    ? payload.spotlight.map((item: any) => {
                        const anime = item?.images?.jpg && typeof item?.title === 'string'
                            ? ({ ...item } as Anime)
                            : item?.anilist
                            ? (mapAnilistToAnime(item.anilist) as Anime)
                            : item?.id || item?.title?.romaji || item?.title?.english || item?.coverImage
                                ? (mapAnilistToAnime(item) as Anime)
                                : (mapScraperToAnime(item) as Anime);
                        anime.anilist_banner_image = item.banner || anime.anilist_banner_image;
                        if (item.poster) {
                            const posterUrl = getDisplayImageUrl(item.poster);
                            anime.images.jpg.image_url = posterUrl;
                            anime.images.jpg.large_image_url = posterUrl;
                            anime.anilist_cover_image = posterUrl;
                        }
                        const cleanTitle = typeof item.title === 'string' ? item.title.split('<note-split>')[0].trim() : '';
                        const cleanJname = typeof item.jname === 'string' ? item.jname.split('<note-split>')[0].trim() : '';
                        anime.title = cleanTitle || anime.title;
                        anime.title_romaji = cleanJname || anime.title_romaji;
                        anime.title_english = anime.title_english || cleanTitle;
                        anime.type = item.type || anime.type || 'TV';
                        anime.synopsis = anime.synopsis || item.description || '';
                        anime.trailer = anime.trailer || item.trailer;
                        if (item.scraperId) anime.scraperId = item.scraperId;
                        return anime;
                    })
                    : [];

                const result = {
                    spotlightAnime,
                    latestUpdates: Array.isArray(payload?.latestEpisodes)
                        ? payload.latestEpisodes.map(mapLatestUpdateItemToAnime)
                        : [],
                    trendingAnime: (payload?.trending?.media?.map(mapTopTenItemToAnime) || []).filter(isReleasedTrendingAnime),
                    popularSeason: (payload?.seasonal?.media?.map(mapTopTenItemToAnime) || []).filter(
                        (item: Anime) => item.season?.toUpperCase() === current.season && item.year === current.year && item.status === 'RELEASING'
                    ),
                    popularMonth: payload?.monthly?.media?.map(mapTopTenItemToAnime) || [],
                    topAnime: payload?.topAnime?.media?.map(mapTopTenItemToAnime) || [],
                    topRatedAnime: payload?.topRated?.media?.map(mapTopTenItemToAnime) || [],
                    animeMovies: payload?.movies?.media?.map(mapTopTenItemToAnime) || [],
                    upcomingAnime: payload?.upcoming?.media?.map(mapTopTenItemToAnime) || [],
                    airingAnime: payload?.airing?.media?.map(mapTopTenItemToAnime) || [],
                    topAnimePagination: {
                        last_visible_page: payload?.topAnime?.pageInfo?.lastPage || 1,
                        current_page: payload?.topAnime?.pageInfo?.currentPage || 1,
                        has_next_page: payload?.topAnime?.pageInfo?.hasNextPage || false,
                    },
                    topTenToday: Array.isArray(payload?.topTen?.day) ? payload.topTen.day.map(mapTopTenItemToAnime) : [],
                    topTenWeek: Array.isArray(payload?.topTen?.week) ? payload.topTen.week.map(mapTopTenItemToAnime) : [],
                    topTenMonth: Array.isArray(payload?.topTen?.month) ? payload.topTen.month.map(mapTopTenItemToAnime) : [],
                };

                if (hasCompleteHomeBundle(result)) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                }
                return result;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    peekTopAnime(page: number = 1, format?: string) {
        const cacheKey = `top-anime-v2-${page}-${format ?? 'all'}`;
        return getCached(cacheKey);
    },

    peekTop100Anime(): Anime[] | null {
        return getCached('top-100-anime-v2', DETAIL_CACHE_TTL);
    },

    async getTop100Anime(): Promise<Anime[]> {
        const cacheKey = 'top-100-anime-v2';
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (Array.isArray(cached) && cached.length > 0) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                let collected: Anime[] = [];
                try {
                    const anilistItems = await getLocalAniListTop100Anime();
                    collected = anilistItems.map(mapAnilistToAnime);
                } catch (err) {
                    console.warn('AniList Top 100 failed, falling back:', err);
                }

                if (collected.length === 0 && shouldUseDirectTmdb()) {
                    const [tvPages, moviePages] = await Promise.all([
                        Promise.all([1, 2, 3, 4, 5].map((p) =>
                            tmdbService.discoverAnime({ page: p, sortBy: 'vote_average.desc', mediaType: 'tv', voteCountGte: 200 }).catch(() => [])
                        )),
                        Promise.all([1, 2].map((p) =>
                            tmdbService.discoverAnime({ page: p, sortBy: 'vote_average.desc', mediaType: 'movie', voteCountGte: 200 }).catch(() => [])
                        )),
                    ]);
                    const raw = [...tvPages.flat(), ...moviePages.flat()]
                        .filter(tmdbService.isAnimeContent)
                        .sort((a, b) => Number(b.vote_average || 0) - Number(a.vote_average || 0));
                    collected = raw.map(mapTmdbSearchResultToAnime);
                } else if (collected.length === 0) {
                    const pages = await Promise.all([1, 2, 3, 4, 5, 6].map((p) =>
                        this.getTopAnime(p).catch(() => ({ data: [] as Anime[] }))
                    ));
                    collected = pages
                        .flatMap((res) => (Array.isArray(res?.data) ? res.data : []))
                        .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
                }

                const seen = new Set<string>();
                const deduped: Anime[] = [];
                for (const item of collected) {
                    const key = String(item.anilistId || item.id || item.mal_id || item.tmdbId || item.title || '').toLowerCase();
                    if (!key || seen.has(key)) continue;
                    seen.add(key);
                    deduped.push(item);
                    if (deduped.length >= 100) break;
                }

                if (deduped.length > 0) {
                    setCache(cacheKey, deduped, DETAIL_CACHE_TTL);
                }
                return deduped;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    prefetchTopAnimeFormats() {
        const formats: Array<string | undefined> = [undefined, 'MOVIE', 'TV', 'OVA', 'ONA', 'SPECIAL'];
        Promise.allSettled(formats.map((format) => this.getTopAnime(1, format))).catch(() => undefined);
    },

    async getLatestUpdates(): Promise<LatestUpdatesResult> {
        const cacheKey = 'allmanga-card-latest-updates-v9';
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;
        const staleCached = getStaleCached(cacheKey);

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise: Promise<LatestUpdatesResult> = (async () => {
            try {
                if (USES_LOCAL_SOURCES) {
                    const latest = await getLocalAllMangaLatestUpdates(1, 18);
                    const result: LatestUpdatesResult = {
                        data: latest.data.map(mapLatestUpdateItemToAnime).filter(hasUsableLatestUpdateAnimeImage),
                    };
                    if (result.data.length > 0) {
                        setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    }
                    return result;
                }
                const res = await fetchJsonWithTimeout(`${API_BASE}/scraper/recently-updated?page=1&limit=18`, {}, 8000);
                if (!res.ok) {
                    throw new Error(`Failed to fetch latest updates: ${res.statusText}`);
                }

                const payload = await res.json();
                const result: LatestUpdatesResult = {
                    data: Array.isArray(payload?.data)
                        ? payload.data
                            .filter(hasUsableLatestUpdateSourceImage)
                            .map(mapLatestUpdateItemToAnime)
                            .filter(hasUsableLatestUpdateAnimeImage)
                        : []
                };

                if (result.data.length > 0) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    return result;
                }

                if (staleCached?.data && Array.isArray(staleCached.data) && staleCached.data.length > 0) {
                    return staleCached;
                }

                return result;
            } catch (err) {
                console.error('getLatestUpdates error:', err);
                if (staleCached?.data && Array.isArray(staleCached.data) && staleCached.data.length > 0) {
                    return staleCached;
                }
                return { data: [] };
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    async getLatestUpdatesPage(page: number = 1, limit: number = 18): Promise<LatestUpdatesPageResult> {
        const cacheKey = `allmanga-card-latest-updates-page-v9-${page}-${limit}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;
        const staleCached = getStaleCached(cacheKey);

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise: Promise<LatestUpdatesPageResult> = (async () => {
            try {
                if (USES_LOCAL_SOURCES) {
                    const latest = await getLocalAllMangaLatestUpdates(page, limit);
                    const result: LatestUpdatesPageResult = {
                        data: latest.data.map(mapLatestUpdateItemToAnime).filter(hasUsableLatestUpdateAnimeImage),
                        pagination: latest.pagination,
                    };
                    if (result.data.length > 0) {
                        setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    }
                    return result;
                }
                const res = await fetchJsonWithTimeout(
                    `${API_BASE}/scraper/recently-updated?page=${page}&limit=${limit}`,
                    {},
                    8000
                );
                if (!res.ok) {
                    throw new Error(`Failed to fetch latest updates page: ${res.statusText}`);
                }

                const payload = await res.json();
                const result: LatestUpdatesPageResult = {
                    data: Array.isArray(payload?.data)
                        ? payload.data
                            .filter(hasUsableLatestUpdateSourceImage)
                            .map(mapLatestUpdateItemToAnime)
                            .filter(hasUsableLatestUpdateAnimeImage)
                        : [],
                    pagination: {
                        last_visible_page: payload?.pagination?.last_visible_page || 1,
                        current_page: payload?.pagination?.current_page || page,
                        has_next_page: payload?.pagination?.has_next_page || false
                    }
                };

                if (result.data.length > 0) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    return result;
                }

                if (staleCached?.data && Array.isArray(staleCached.data) && staleCached.data.length > 0) {
                    return staleCached;
                }

                return result;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    // Fetch top anime from the TMDB-backed catalog (deduplicated).
    async getTopAnime(page: number = 1, format?: string) {
        const cacheKey = `top-anime-v2-${page}-${format ?? 'all'}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;

        // Check for in-flight request
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                if (shouldUseDirectTmdb()) {
                    const mediaType = String(format || '').toUpperCase() === 'MOVIE' ? 'movie' : 'tv';
                    const pageData = await tmdbService.discoverAnime({ page, sortBy: 'popularity.desc', mediaType });
                    const result = buildTmdbPageResult(pageData, page, 18);
                    if (result.data.length > 0) {
                        setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    }
                    return result;
                }
                const res = await fetch(`${API_BASE}/anime/popular?page=${page}&limit=18`);
                if (!res.ok) {
                    throw new Error(`Failed to fetch top anime: ${res.statusText}`);
                }
                const data = await res.json();
                const result = {
                    data: (data.media?.map(mapAnilistToAnime) || []).filter(isReleasedTrendingAnime),
                    pagination: {
                        last_visible_page: data.pageInfo?.lastPage || 1,
                        current_page: data.pageInfo?.currentPage || 1,
                        has_next_page: data.pageInfo?.hasNextPage || false
                    }
                };

                if (result.data.length > 0) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                }
                return result;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    // AniList-first search: natively matches English, Romaji, Native, and all official synonyms/alt titles
    // in ~200ms without stalling on TMDB or missing Japanese/alternative titles. TMDB remains as fallback.
    async searchAnime(query: string, page: number = 1, limit: number = 18) {
        const normalized = query.trim().toLowerCase();
        const cacheKey = `anime-search:v2:${normalized}:${page}:${limit}`;
        const cached = getCached(cacheKey, 3 * 60 * 1000);
        if (cached) return cached;
        const existing = inFlightRequests.get(cacheKey);
        if (existing) return existing;

        const request = (async () => {
            try {
                const data = USES_LOCAL_SOURCES
                    ? await Promise.race([
                        getLocalAniListAnimePage({ page, perPage: limit, search: query, sort: ['SEARCH_MATCH', 'POPULARITY_DESC'] }),
                        new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('AniList search timeout')), 4000)),
                    ])
                    : await fetchJsonWithTimeout(
                        `${API_BASE}/anilist/search?q=${encodeURIComponent(query)}&page=${page}&limit=${limit}`,
                        {},
                        4000
                    ).then(async (res) => {
                        if (!res.ok) throw new Error(`Anime search failed with status ${res.status}`);
                        return res.json();
                    });

                const mapped = data.media?.map(mapAnilistToAnime) || [];
                if (mapped.length > 0) {
                    const result = {
                        data: mapped,
                        pagination: {
                            last_visible_page: data.pageInfo?.lastPage || 1,
                            current_page: data.pageInfo?.currentPage || page,
                            has_next_page: data.pageInfo?.hasNextPage || false
                        }
                    };
                    setCache(cacheKey, result, 3 * 60 * 1000);
                    return result;
                }
            } catch {
                // Fall back to TMDB if AniList is unavailable or rate-limited.
            }

            const tmdbItems = await tmdbService.searchMulti(query, page).catch(() => []);
            const tmdbResult = buildTmdbPageResult(tmdbItems, page, limit);
            if (tmdbResult.data.length > 0) {
                setCache(cacheKey, tmdbResult, 3 * 60 * 1000);
            }
            return tmdbResult;
        })().finally(() => inFlightRequests.delete(cacheKey));

        inFlightRequests.set(cacheKey, request);
        return request;
    },

    async getAnimeByGenre(genre: string, page = 1, limit = 24) {
        const cacheKey = `tmdb-anime-genre:v2:${genre.trim().toLowerCase()}:${page}:${limit}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;
        const inFlight = inFlightRequests.get(cacheKey);
        if (inFlight) return inFlight;
        const request = (async () => {
            if (shouldUseDirectTmdb()) {
                const genreId = TMDB_ANIME_GENRES[genre.trim().toLowerCase()];
                const items = await tmdbService.discoverAnime({ page, genreId, sortBy: 'popularity.desc' });
                const result = buildTmdbPageResult(items, page, limit);
                if (result.data.length > 0) setCache(cacheKey, result, DETAIL_CACHE_TTL);
                return result;
            }
            const res = await fetchJsonWithTimeout(
                `${API_BASE}/anime/genre/${encodeURIComponent(genre)}?page=${page}&limit=${limit}`,
                {},
                8000
            );
            if (!res.ok) throw new Error(`Anime genre request failed (${res.status})`);
            const payload = await res.json();
            const result = {
                data: (payload.media || []).map(mapAnilistToAnime),
                pagination: {
                    last_visible_page: payload.pageInfo?.lastPage || page,
                    current_page: payload.pageInfo?.currentPage || page,
                    has_next_page: payload.pageInfo?.hasNextPage || false,
                },
            };
            if (result.data.length > 0) setCache(cacheKey, result, DETAIL_CACHE_TTL);
            return result;
        })().finally(() => inFlightRequests.delete(cacheKey));
        inFlightRequests.set(cacheKey, request);
        return request;
    },

    // Search anime on scraper (AnimePahe)
    async searchAnimeScraper(query: string, page: number = 1, limit: number = 18) {
        const normalizedQuery = query.trim().toLowerCase();
        const cacheKey = `scraper-search:${normalizedQuery}`;

        let items = getCached(cacheKey) as any[] | null;
        if (!items) {
            const mem = scraperSearchCache.get(cacheKey);
            if (mem && Date.now() - mem.timestamp < SCRAPER_SEARCH_TTL) {
                items = mem.data;
            }
        }

        if (!items) {
            if (inFlightRequests.has(cacheKey)) {
                items = await inFlightRequests.get(cacheKey);
            } else {
                const fetchPromise = (async () => {
                    const { data } = await apiClient.get('/scraper/search', {
                        params: { q: query },
                    });
                    return Array.isArray(data) ? data : (data?.data || []);
                })()
                    .finally(() => {
                        inFlightRequests.delete(cacheKey);
                    });
                inFlightRequests.set(cacheKey, fetchPromise);
                items = await fetchPromise;
            }

            const fetchedItems = items ?? [];
            items = fetchedItems;
            setCache(cacheKey, fetchedItems);
            scraperSearchCache.set(cacheKey, { data: fetchedItems, timestamp: Date.now() });
        }

        const resolvedItems = items ?? [];
        const safeLimit = Math.max(1, limit);
        const total = resolvedItems.length;
        const lastPage = Math.max(1, Math.ceil(total / safeLimit));
        const currentPage = Math.min(Math.max(page, 1), lastPage);
        const start = (currentPage - 1) * safeLimit;
        const pageItems = resolvedItems.slice(start, start + safeLimit).map(mapScraperToAnime);
        return {
            data: pageItems,
            pagination: {
                last_visible_page: lastPage,
                current_page: currentPage,
                has_next_page: currentPage < lastPage
            }
        };
    },

    // Get A-Z List from AniList.
    async getAZList(letter: string, page: number = 1) {
        const normalizedLetter = normalizeAZListLetter(letter);
        const cacheKey = `anilist-az-list:${normalizedLetter}:${page}`;
        const cached = getCached(cacheKey, AZ_LIST_CACHE_TTL);
        if (cached) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                const isBroadPage = normalizedLetter === 'All' || normalizedLetter === '#' || normalizedLetter === '0-9';
                if (shouldUseDirectTmdb()) {
                    const rawItems = isBroadPage
                        ? await tmdbService.discoverAnime({ page, sortBy: 'popularity.desc' })
                        : (await Promise.all([0, 1, 2].map((offset) =>
                            tmdbService.discoverAnime({ page: ((page - 1) * 3) + offset + 1, sortBy: 'original_name.asc' })
                        ))).flat();
                    const expected = normalizedLetter.toLowerCase();
                    const filtered = isBroadPage
                        ? rawItems
                        : rawItems.filter((item) => {
                            const title = item.name || item.title || item.original_name || item.original_title || '';
                            return title.toLowerCase().startsWith(expected);
                        });
                    const result = buildTmdbPageResult(filtered, page, 24);
                    if (result.data.length > 0) {
                        setCache(cacheKey, result, AZ_LIST_CACHE_TTL);
                    }
                    return result;
                }
                const endpoint = isBroadPage
                    ? `${API_BASE}/anime/popular?page=${page}&limit=24`
                    : `${API_BASE}/anime/search?q=${encodeURIComponent(normalizedLetter)}&page=${page}&limit=24`;
                const res = await fetch(endpoint);
                if (!res.ok) {
                    throw new Error(`Failed to fetch A-Z list: ${res.statusText}`);
                }
                const payload = await res.json();
                const media = Array.isArray(payload?.media) ? payload.media : [];

                const result = {
                    data: media.map(mapAnilistToAnime),
                    pagination: {
                        last_visible_page: payload?.pageInfo?.lastPage || page,
                        current_page: payload?.pageInfo?.currentPage || page,
                        has_next_page: payload?.pageInfo?.hasNextPage || false,
                    }
                };

                if (result.data.length > 0) {
                    setCache(cacheKey, result, AZ_LIST_CACHE_TTL);
                }

                return result;
            } catch (error) {
                const stale = getStaleCached(cacheKey);
                if (stale) {
                    return stale;
                }
                throw error;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    async prefetchAZList(letter: string, page: number = 1) {
        await this.getAZList(letter, page).catch(() => undefined);
    },

    async getAnimeDetails(id: number | string, format?: string) {
        const routeRef = parseAnimeRouteId(id);
        if (!routeRef || routeRef.source === 'scraper') {
            return { data: null };
        }
        const cacheKey = getAnimeDetailsCacheKey(id);
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                if (shouldUseDirectTmdb() && routeRef.source === 'tmdb') {
                    const localData = await tmdbService.getAnimeByTmdbId(Number(routeRef.id), format);
                    const result = { data: localData };
                    if (result.data) setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    return result;
                }
                if (USES_LOCAL_SOURCES) {
                    if (routeRef.source !== 'anilist') return { data: null };
                    const localData = await getLocalAniListAnimeDetails(Number(routeRef.id));
                    const result = { data: mapAnilistToAnime(localData) as Anime };
                    if (result.data) {
                        setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    }
                    return result;
                }
                const formatParam = format ? `&format=${encodeURIComponent(format)}` : '';
                const identityParam = routeRef.source === 'tmdb'
                    ? `tmdbId=${routeRef.id}`
                    : `malId=${routeRef.id}`;
                let res = routeRef.source === 'anilist'
                    ? await fetch(`${API_BASE}/anilist/anime/${routeRef.id}`).catch(() => null)
                    : await fetch(`${API_BASE}/anime/metadata?${identityParam}${formatParam}`).catch(() => null);
                let data = res && res.ok ? await res.json().catch(() => null) : null;
                if ((!data || data.error) && routeRef.source === 'anilist') {
                    res = await fetch(`${API_BASE}/anilist/anime/${routeRef.id}`).catch(() => null);
                    data = res && res.ok ? await res.json().catch(() => null) : null;
                }
                if (!data || data.error) return { data: null };
                const result = { data: mapAnilistToAnime(data) };
                if (result.data) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                }
                return result;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    async getAnimeSeasonChain(anime: Anime) {
        const title = String(
            anime.title_english || anime.title || anime.title_romaji || anime.title_japanese || ''
        ).replace(/\s+/g, ' ').trim();
        if (!title) return null;

        const anilistId = anime.source === 'anilist' ? Number(anime.id || 0) : 0;
        const cacheKey = `anilist-season-chain:v8:${anilistId || title.toLowerCase()}`;
        const cached = getCached(cacheKey, 24 * 60 * 60 * 1000);
        if (cached) return cached as Anime;
        const inFlight = inFlightRequests.get(cacheKey);
        if (inFlight) return inFlight as Promise<Anime | null>;

        const request = (async (): Promise<Anime | null> => {
            try {
                const payload = USES_LOCAL_SOURCES
                    ? await getLocalAniListAnimeSeasonChain(title, anilistId).catch(() => null)
                    : await fetchJsonWithTimeout(
                        `${API_BASE}/anilist/season-chain?title=${encodeURIComponent(title)}${anilistId ? `&id=${anilistId}` : ''}`,
                        {},
                        8000
                    ).then((response) => response.ok ? response.json() : null).catch(() => null);
                const mapped = payload ? mapAnilistToAnime(payload) : null;
                if (mapped) setCache(cacheKey, mapped, 24 * 60 * 60 * 1000);
                return mapped;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, request);
        return request;
    },

    async getAniListSeasonDetails(id: number) {
        if (!Number.isFinite(id) || id <= 0) return null;
        const cacheKey = `anilist-season-details:v1:${id}`;
        const cached = getCached(cacheKey, 24 * 60 * 60 * 1000);
        if (cached) return cached as Anime;
        const inFlight = inFlightRequests.get(cacheKey);
        if (inFlight) return inFlight as Promise<Anime | null>;

        const request = (async (): Promise<Anime | null> => {
            try {
                const payload = USES_LOCAL_SOURCES
                    ? await getLocalAniListAnimeDetails(id).catch(() => null)
                    : await fetchJsonWithTimeout(`${API_BASE}/anilist/anime/${id}`, {}, 8000)
                        .then((response) => response.ok ? response.json() : null)
                        .catch(() => null);
                const mapped = payload ? mapAnilistToAnime(payload) : null;
                if (mapped) setCache(cacheKey, mapped, 24 * 60 * 60 * 1000);
                return mapped;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, request);
        return request;
    },

    async getAnimeDetailsFast(id: number | string, format?: string) {
        const routeRef = parseAnimeRouteId(id);
        if (!routeRef || routeRef.source === 'scraper') {
            return { data: null, episodes: [], scraperSession: null };
        }
        const cacheKey = getAnimeDetailsFastCacheKey(id);
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) {
            const cachedAnime = (cached as any)?.data as Anime | null | undefined;
            const cachedEpisodes = Array.isArray((cached as any)?.episodes) ? (cached as any).episodes : [];
            const cachedSession = String((cached as any)?.scraperSession || '').trim();
            if (cachedSession && cachedEpisodes.length > 0) {
                return cached;
            }
            if (hasSufficientEpisodePayload(cachedAnime, { episodes: cachedEpisodes })) {
                return cached;
            }
            if (cachedSession && !isSupportedScraperSessionId(cachedSession)) {
                clearCacheEntry(cacheKey);
            }
        }
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                if (!navigator.onLine) {
                    throw new Error('Offline');
                }
                if (shouldUseDirectTmdb() && routeRef.source === 'tmdb') {
                    const mappedAnime = await tmdbService.getAnimeByTmdbId(Number(routeRef.id), format);
                    const result = { data: mappedAnime, episodes: [], scraperSession: null };
                    if (mappedAnime) setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    return result;
                }
                if (USES_LOCAL_SOURCES) {
                    if (routeRef.source !== 'anilist') return { data: null, episodes: [], scraperSession: null };
                    const localData = await getLocalAniListAnimeDetails(Number(routeRef.id));
                    const mappedAnime = localData ? (mapAnilistToAnime(localData) as Anime) : null;
                    const result = {
                        data: mappedAnime,
                        episodes: [],
                        scraperSession: null,
                    };
                    if (hasSufficientEpisodePayload(mappedAnime, result)) {
                        setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    }
                    return result;
                }
                const formatParam = format ? `&format=${encodeURIComponent(format)}` : '';
                let payload: any = null;
                if (routeRef.source === 'anilist') {
                    const res = await fetch(`${API_BASE}/anilist/anime/${routeRef.id}/fast`).catch(() => null);
                    payload = res && res.ok ? await res.json().catch(() => null) : null;
                } else {
                    const identityParam = routeRef.source === 'tmdb'
                        ? `tmdbId=${routeRef.id}`
                        : `malId=${routeRef.id}`;
                    const res = await fetch(`${API_BASE}/anime/metadata?${identityParam}${formatParam}`).catch(() => null);
                    const data = res && res.ok ? await res.json().catch(() => null) : null;
                    payload = data && !data.error
                        ? { anime: data, episodes: [], scraperSession: null }
                        : null;
                }
                const mappedAnime = payload?.anime && !payload.error
                    ? (mapAnilistToAnime(payload.anime) as Anime)
                    : null;

                const result = {
                    data: mappedAnime,
                    episodes: Array.isArray(payload?.episodes) ? payload.episodes : [],
                    scraperSession: extractSupportedScraperSession(payload?.scraperSession) || null,
                };
                if (hasSufficientEpisodePayload(mappedAnime, result)) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                }
                return result;
            } catch (error) {
                const stale = getStaleCached(cacheKey);
                if (stale) return stale;

                try {
                    const downloads = await downloadService.getDownloads();
                    const targetStr = String(id).trim();
                    const matching = downloads.filter((d: DownloadedEpisode) => String(d.animeId).trim() === targetStr);
                    if (matching.length > 0) {
                        const first = matching[0];
                        return {
                            data: {
                                id: Number(id) || 0,
                                mal_id: Number(id) || 0,
                                title: first.animeTitle,
                                title_english: first.animeTitle,
                                images: {
                                    jpg: {
                                        image_url: first.animeImage,
                                        large_image_url: first.animeImage,
                                    }
                                },
                                episodes: matching.length,
                                status: 'Completed',
                                synopsis: 'Offline Downloaded Series',
                            },
                            episodes: matching.map((d: DownloadedEpisode) => ({
                                session: d.id,
                                episodeNumber: String(d.episodeNumber),
                                title: d.episodeTitle || `Episode ${d.episodeNumber}`,
                                snapshot: d.animeImage,
                            })),
                            scraperSession: null,
                        };
                    }
                } catch {
                    /* ignore fallback error */
                }
                return { data: null, episodes: [], scraperSession: null };
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    // Identify AniList ID from Scraper Slug/Title
    async identifyAnime(slug: string, title: string) {
        const res = await fetch(`${API_BASE}/mapping/identify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slug, title })
        });
        if (!res.ok) return null;
        return res.json();
    },

    // Search anime on scraper
    async searchScraper(title: string) {
        const { data } = await apiClient.get('/scraper/search', {
            params: { q: title },
        });
        return data;
    },

    async searchAnimePahe(title: string) {
        const normalizedTitle = title.trim().toLowerCase();
        const cacheKey = `animepahe-search:${normalizedTitle}`;
        const cached = getCached(cacheKey, SCRAPER_SEARCH_TTL);
        if (cached) return cached;
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = apiClient.get('/scraper/search/animepahe', {
            params: { q: title },
        })
            .then(({ data }) => {
                if (Array.isArray(data) && data.length > 0) {
                    setCache(cacheKey, data, SCRAPER_SEARCH_TTL);
                }
                return data;
            })
            .finally(() => {
                inFlightRequests.delete(cacheKey);
            });

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    async searchAllManga(title: string) {
        const normalizedTitle = title.trim().toLowerCase();
        const cacheKey = `allmanga-search:${normalizedTitle}`;
        const cached = getCached(cacheKey, SCRAPER_SEARCH_TTL);
        if (cached) return cached;
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = apiClient.get('/scraper/search/allmanga', {
            params: { q: title },
        })
            .then(({ data }) => {
                if (Array.isArray(data) && data.length > 0) {
                    setCache(cacheKey, data, SCRAPER_SEARCH_TTL);
                }
                return data;
            })
            .finally(() => {
                inFlightRequests.delete(cacheKey);
            });

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    // Get popular this season from the TMDB-backed catalog (deduplicated).
    async getPopularThisSeason(page: number = 1, limit: number = 10) {
        const seasonWindow = getHomeSeason();
        const cacheKey = `popular-season-v4-${seasonWindow.key}-${page}-${limit}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                try {
                    const result = await this.browseAnime({
                        page, perPage: limit, sort: ['POPULARITY_DESC'],
                        season: seasonWindow.season, seasonYear: seasonWindow.year, status: 'RELEASING',
                    });
                    return {
                        data: result.media,
                        pagination: {
                            last_visible_page: result.pageInfo.lastPage,
                            current_page: result.pageInfo.currentPage,
                            has_next_page: result.pageInfo.hasNextPage,
                        },
                    };
                } catch (error) {
                    console.warn('Seasonal AniList request failed, trying alternate sources', error);
                }
                if (shouldUseDirectTmdb()) {
                    const pageData = await tmdbService.discoverAnime({
                        page,
                        sortBy: 'popularity.desc',
                        firstAirDateGte: seasonWindow.start,
                        firstAirDateLte: seasonWindow.end,
                    });
                    const result = buildTmdbPageResult(pageData, page, limit);
                    if (result.data.length > 0) setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    return result;
                }
                const res = await fetch(`${API_BASE}/anime/seasonal?season=${seasonWindow.season}&year=${seasonWindow.year}&page=${page}&limit=${limit}`);
                if (!res.ok) {
                    console.warn(`Failed to fetch popular season: ${res.statusText}`);
                    return { data: [], pagination: null };
                }
                const data = await res.json();
                const result = {
                    data: data.media?.map(mapAnilistToAnime) || [],
                    pagination: {
                        last_visible_page: data.pageInfo?.lastPage || 1,
                        current_page: data.pageInfo?.currentPage || 1,
                        has_next_page: data.pageInfo?.hasNextPage || false
                    }
                };

                if (result.data.length > 0) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                }
                return result;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },


    // Get episodes from scraper. Backend/Redis is the primary cache layer.
    async getEpisodes(session: string, options?: { expectedEpisodes?: number }) {
        const expectedEpisodes = Number(options?.expectedEpisodes || 0);
        const cacheKey = `episodes:v10:${session}:${expectedEpisodes > 0 ? `min-${expectedEpisodes}` : 'any'}`;
        const hasEnoughEpisodes = (payload: any) => {
            const episodes = Array.isArray(payload?.episodes) ? payload.episodes : [];
            if (episodes.length === 0) return false;
            if (expectedEpisodes > 0 && episodes.length < expectedEpisodes) return false;
            return true;
        };
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached && hasEnoughEpisodes(cached)) return cached;
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                const { data } = await apiClient.get('/scraper/episodes', {
                    params: {
                        session,
                        ...(expectedEpisodes > 0 ? { expectedEpisodes } : {}),
                    },
                });

                if (data?.episodes && Array.isArray(data.episodes) && data.episodes.length > 0) {
                    setCache(cacheKey, data, DETAIL_CACHE_TTL);
                }

                return data;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    // Get mapping from AniList ID to Scraper Session
    async getAnimeMapping(malId: string | number) {
        return mappingCache.get(String(malId)) || null;
    },

    // Save mapping
    async saveAnimeMapping(malId: string | number, session: string) {
        if (!session) return;
        mappingCache.set(String(malId), session);
    },

    async clearAnimeMapping(malId: string | number) {
        mappingCache.delete(String(malId));
    },

    invalidateAnimeDetailsFast(id: number | string) {
        clearCacheEntry(getAnimeDetailsFastCacheKey(id));
    },

    // Get stream links from scraper
    async getStreams(animeSession: string, episodeSession: string, options?: {
        provider?: string;
        title?: string;
        titles?: string[];
        year?: string | number;
        format?: string;
        episodeNumber?: number;
        anilistId?: number;
        malId?: number;
    }) {
        const rawProvider = String(options?.provider || 'auto').trim().toLowerCase() || 'auto';
        const provider = rawProvider === 'frieren' ? 'hianime'
            : (rawProvider === 'stark' || rawProvider === 'start') ? 'anikoto'
            : rawProvider === 'fern' ? 'animegg'
            : (rawProvider === 'himmel' || rawProvider === 'reanime') ? 'miruro'
            : rawProvider;
        const lookupScope = getStreamLookupCacheScope({ ...options, provider });
        const scopedEpisodeSession = lookupScope ? `${episodeSession}:${lookupScope}` : episodeSession;
        const effectiveProvider = USES_LOCAL_SOURCES && provider !== 'miruro' ? 'mobile_local' : provider;
        const cacheKey = getStreamCacheKey(animeSession, scopedEpisodeSession, effectiveProvider);
        const cached = getCachedStream(cacheKey);
        if (cached) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                if (USES_LOCAL_SOURCES) {
                    const localStreams = provider === 'miruro'
                        ? await getLocalMiruroStreams(
                            Number(options?.anilistId || animeSession.replace(/^al-/, '')),
                            Number(options?.episodeNumber || 1), options?.title || '',
                        )
                        : await getLocalHiAnimeStreams(
                            options?.title || animeSession,
                            Number(options?.episodeNumber || 1),
                            options?.titles || [],
                            // Zoko's direct route is MAL-keyed. Passing an AniList
                            // ID here can resolve a different title with a valid
                            // response, leaving the player stuck on the wrong media.
                            options?.malId,
                            options?.anilistId,
                        );
                    if (Array.isArray(localStreams) && localStreams.length > 0) {
                        setCachedStream(cacheKey, localStreams);
                    }
                    return localStreams;
                }


                const { data } = await apiClient.get('/scraper/streams', {
                    params: {
                        anime_session: animeSession,
                        ep_session: episodeSession,
                        provider,
                        ...(options?.episodeNumber ? { ep_number: options.episodeNumber } : {}),
                        ...(options?.title ? { title: options.title } : {}),
                        ...(Array.isArray(options?.titles) && options.titles.length > 0 ? { alt_titles: options.titles.join('|') } : {}),
                        ...(options?.year ? { year: options.year } : {}),
                        ...(options?.format ? { format: options.format } : {}),
                        ...(options?.anilistId ? { anilist_id: options.anilistId } : {}),
                        _cb: Date.now(),
                    },
                });
                const normalized = Array.isArray(data)
                    ? data.map((item: any) => ({
                        ...item,
                        url: normalizeStreamUrl(item),
                        directUrl: normalizeProxyUrl(item?.directUrl),
                        isHls: (String(item?.server || '').trim().toLowerCase() === 'kwik' || isKwikUrl(item?.url))
                            ? false
                            : item?.isHls,
                        subtitles: Array.isArray(item?.subtitles)
                            ? item.subtitles.map((sub: any) => ({
                                ...sub,
                                url: normalizeProxyUrl(sub?.url),
                            }))
                            : item?.subtitles,
                    }))
                    : data;
                const filtered = Array.isArray(normalized) && (provider === 'auto' || provider === 'animepahe') && extractAnimePaheSession(animeSession)
                    ? normalized.filter((item: any) => isAnimePaheOnlyStream(item))
                    : normalized;
                const resolved = filtered;
                if (Array.isArray(resolved) && resolved.length > 0) {
                    setCachedStream(cacheKey, resolved);
                }
                return resolved;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    invalidateStreamCache(animeSession: string, episodeSession?: string, provider = 'auto') {
        if (!animeSession) return;

        const rawProvider = String(provider || 'auto').trim().toLowerCase() || 'auto';
        const normalizedProvider = rawProvider === 'frieren' ? 'hianime'
            : (rawProvider === 'stark' || rawProvider === 'start') ? 'anikoto'
            : rawProvider === 'fern' ? 'animegg'
            : (rawProvider === 'himmel' || rawProvider === 'reanime') ? 'miruro'
            : rawProvider;
        const effectiveProvider = USES_LOCAL_SOURCES && normalizedProvider !== 'miruro' ? 'mobile_local' : normalizedProvider;

        if (episodeSession) {
            clearCachedStream(getStreamCacheKey(animeSession, episodeSession, effectiveProvider));
            inFlightRequests.delete(getStreamCacheKey(animeSession, episodeSession, effectiveProvider));
            const scopedPrefix = `streams:${STREAM_CACHE_VERSION}:${effectiveProvider}:${animeSession}:${episodeSession}:`;
            Array.from(streamCache.keys())
                .filter((key) => key.startsWith(scopedPrefix))
                .forEach((key) => clearCachedStream(key));
            Array.from(inFlightRequests.keys())
                .filter((key) => key.startsWith(scopedPrefix))
                .forEach((key) => inFlightRequests.delete(key));
            try {
                for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
                    const key = sessionStorage.key(i);
                    if (key && key.startsWith(`${PERSISTED_STREAM_CACHE_PREFIX}:${scopedPrefix}`)) {
                        sessionStorage.removeItem(key);
                    }
                }
            } catch {
                // Ignore storage errors.
            }
            return;
        }

        const prefix = `streams:${STREAM_CACHE_VERSION}:`;
        Array.from(streamCache.keys())
            .filter((key) => key.startsWith(prefix) && key.includes(`:${animeSession}:`))
            .forEach((key) => clearCachedStream(key));
        Array.from(inFlightRequests.keys())
            .filter((key) => key.startsWith(prefix) && key.includes(`:${animeSession}:`))
            .forEach((key) => inFlightRequests.delete(key));
        try {
            for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
                const key = sessionStorage.key(i);
                if (key && key.startsWith(`${PERSISTED_STREAM_CACHE_PREFIX}:${prefix}`)) {
                    sessionStorage.removeItem(key);
                }
            }
        } catch {
            // Ignore storage errors.
        }
    },

    // Get popular this month from the TMDB-backed catalog (deduplicated).
    async getPopularThisMonth(page: number = 1, limit: number = 10) {
        const cacheKey = `popular-month-v2-${page}-${limit}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                if (shouldUseDirectTmdb()) {
                    const pageData = await tmdbService.discoverAnime({ page, sortBy: 'popularity.desc' });
                    const result = buildTmdbPageResult(pageData, page, limit);
                    if (result.data.length > 0) setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    return result;
                }
                const res = await fetch(`${API_BASE}/anime/popular?page=${page}&limit=${limit}`);
                if (!res.ok) {
                    console.warn(`Failed to fetch popular this month: ${res.statusText}`);
                    return { data: [], pagination: null };
                }
                const data = await res.json();
                const result = {
                    data: data.media?.map(mapAnilistToAnime) || [],
                    pagination: {
                        last_visible_page: data.pageInfo?.lastPage || 1,
                        current_page: data.pageInfo?.currentPage || 1,
                        has_next_page: data.pageInfo?.hasNextPage || false
                    }
                };

                if (result.data.length > 0) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                }
                return result;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    async prefetchStreams(animeSession: string, episodeSessions: string[]) {
        const sessions = [...new Set(episodeSessions.filter(Boolean))];
        if (!animeSession || sessions.length === 0 || USES_LOCAL_SOURCES) return;

        await fetch(`${API_BASE}/scraper/prefetch/streams`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                anime_session: animeSession,
                ep_sessions: sessions,
            }),
        }).catch(() => undefined);
    },

    async getAnimeStream(tmdbId: number, episode: number, source = 'videasy', title?: string, year?: number | string) {
        let url = `${API_BASE}/anime/stream?tmdbId=${tmdbId}&episode=${episode}&source=${source}`;
        if (title) url += `&title=${encodeURIComponent(title)}`;
        if (year) url += `&year=${year}`;
        const res = await fetchJsonWithTimeout(url, {}, 25000);
        if (!res.ok) throw new Error('Failed to fetch anime stream');
        const data = await res.json();
        return Array.isArray(data) ? data : [data];
    },

    // Wipe the backend in-memory stream cache + all frontend sessionStorage stream entries.
    async clearStreamCache() {
        if (!USES_LOCAL_SOURCES) {
        try {
            await fetch(`${API_BASE}/scraper/clear-stream-cache`, { method: 'POST' });
        } catch { /* ignore if backend unavailable */ }
        }
        try {
            const toDelete: string[] = [];
            for (let i = 0; i < sessionStorage.length; i++) {
                const k = sessionStorage.key(i);
                if (k && k.startsWith('yorumi_stream_cache_')) toDelete.push(k);
            }
            toDelete.forEach(k => sessionStorage.removeItem(k));
        } catch { /* ignore */ }
        streamCache.clear();
    },

    // Get native spotlight anime from TMDB trending pool
    async getSpotlightAnime() {
        try {
            let spotlight: unknown[] = [];
            if (shouldUseDirectTmdb()) {
                spotlight = (await tmdbService.getTrendingAnime(1)).slice(0, 8).map(mapTmdbSearchResultToAnime);
            } else {
                const res = await fetchJsonWithTimeout(`${API_BASE}/anime/trending?limit=8`, {}, 12000);
            if (!res.ok) throw new Error('Failed to fetch spotlight');
            const data = await res.json();
                spotlight = data?.media || [];
            }

            const processedSpotlight = (spotlight || []).map((item: any) => {
                const anime = (item?.source === 'tmdb' && item?.tmdbId
                    ? item
                    : item?.anilist
                    ? mapAnilistToAnime(item.anilist)
                    : item?.id || item?.title?.romaji || item?.title?.english || item?.coverImage
                        ? mapAnilistToAnime(item)
                        : mapScraperToAnime(item)) as Anime;

                anime.anilist_banner_image = item.banner || anime.anilist_banner_image;
                if (item.poster) {
                    const posterUrl = getDisplayImageUrl(item.poster);
                    anime.images.jpg.image_url = posterUrl;
                    anime.images.jpg.large_image_url = posterUrl;
                    anime.anilist_cover_image = posterUrl;
                }
                if (typeof item.title === 'string') {
                    const cleanTitle = item.title.split('<note-split>')[0].trim();
                    anime.title = cleanTitle || anime.title;
                    anime.title_english = anime.title_english || cleanTitle;
                }
                const cleanJname = item.jname ? item.jname.split('<note-split>')[0].trim() : '';
                anime.title_romaji = cleanJname || anime.title_romaji;
                anime.type = item.type || anime.type || 'TV';
                anime.synopsis = anime.synopsis || item.description || '';
                anime.trailer = anime.trailer || item.trailer;
                if (item.scraperId) anime.scraperId = item.scraperId;
                return anime;
            });
            if (processedSpotlight.length < 3) {
                const trendingFallback = await this.getTrendingAnime(1, 8).catch(() => ({ data: [] as Anime[] }));
                if (Array.isArray(trendingFallback?.data) && trendingFallback.data.length > processedSpotlight.length) {
                    return { data: trendingFallback.data.slice(0, 8) };
                }
            }
            if (processedSpotlight.length === 0) {
                throw new Error('Spotlight endpoint returned no items');
            }
            return { data: processedSpotlight };
        } catch (error) {
            console.error('Error in getSpotlightAnime:', error);
            throw error;
        }
    },

    // Get trending anime from the TMDB-backed catalog (deduplicated).
    async getTrendingAnime(page: number = 1, limit: number = 24) {
        const cacheKey = `trending-v4-${page}-${limit}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;

        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey);
        }

        const fetchPromise = (async () => {
            try {
                if (USES_LOCAL_SOURCES) {
                    const data = await getLocalAniListAnimePage({ page, perPage: limit, sort: ['TRENDING_DESC'] });
                    const result = {
                        data: data.media.map(mapAnilistToAnime).filter(isReleasedTrendingAnime),
                        pagination: {
                            last_visible_page: data.pageInfo.lastPage || 1,
                            current_page: data.pageInfo.currentPage || page,
                            has_next_page: Boolean(data.pageInfo.hasNextPage),
                        },
                    };
                    if (result.data.length > 0) {
                        setCache(cacheKey, result, DETAIL_CACHE_TTL);
                    }
                    return result;
                }
                const res = await fetch(`${API_BASE}/anilist/trending?page=${page}&limit=${limit}`);
                if (!res.ok) {
                    console.warn(`Failed to fetch trending: ${res.statusText}`);
                    return { data: [], pagination: null };
                }

                const data = await res.json();
                const result = {
                    data: data.media?.map(mapAnilistToAnime) || [],
                    pagination: {
                        last_visible_page: data.pageInfo?.lastPage || 1,
                        current_page: data.pageInfo?.currentPage || 1,
                        has_next_page: data.pageInfo?.hasNextPage || false
                    }
                };

                if (result.data.length > 0) {
                    setCache(cacheKey, result, DETAIL_CACHE_TTL);
                }
                return result;
            } finally {
                inFlightRequests.delete(cacheKey);
            }
        })();

        inFlightRequests.set(cacheKey, fetchPromise);
        return fetchPromise;
    },

    // Get airing schedule for a time range
    async getAiringSchedule(start: number, end: number): Promise<any[]> {
        return []; // Deprecated: no longer using AniList schedule
    },

    // Get list of genres
    async getGenres(): Promise<{name: string; color: string}[]> {
        return [
            { name: 'Action', color: '#ff6b6b' },
            { name: 'Adventure', color: '#4ecdc4' },
            { name: 'Comedy', color: '#ffd93d' },
            { name: 'Drama', color: '#ff8c42' },
            { name: 'Fantasy', color: '#9d4edd' },
            { name: 'Horror', color: '#e5383b' },
            { name: 'Mecha', color: '#a0a0a0' },
            { name: 'Mystery', color: '#118ab2' },
            { name: 'Psychological', color: '#7b2cbf' },
            { name: 'Romance', color: '#ffb5a7' },
            { name: 'Sci-Fi', color: '#4cc9f0' },
            { name: 'Slice of Life', color: '#06d6a0' },
            { name: 'Sports', color: '#fca311' },
            { name: 'Supernatural', color: '#3a0ca3' },
            { name: 'Thriller', color: '#d90429' }
        ];
    },

    // Get random anime (Client-side pool for speed)
    async getRandomAnime() {
        // If queue is empty or running low, trigger a refill if not already happening
        if (randomAnimeQueue.length === 0) {
            if (!refillPromise) {
                refillPromise = (async () => {
                    try {
                        const res = await fetch(`${API_BASE}/anime/popular?limit=50`);
                        if (!res.ok) throw new Error('Failed to fetch random anime batch');
                        const data = await res.json();
                        const batch = data.media || [];

                        // Shuffle the batch
                        for (let i = batch.length - 1; i > 0; i--) {
                            const j = Math.floor(Math.random() * (i + 1));
                            [batch[i], batch[j]] = [batch[j], batch[i]];
                        }

                        randomAnimeQueue.push(...batch);
                    } catch (error) {
                        console.error('Error replenishing random queue:', error);
                        // Fallback if fetch fails
                        randomAnimeQueue.push({ id: Math.floor(Math.random() * 50000) + 1 });
                    } finally {
                        refillPromise = null;
                    }
                })();
            }

            // Wait for the refill to complete
            await refillPromise;
        }

        return randomAnimeQueue.pop() || { id: 1 };
    },

};

// Queue to store random anime IDs locally
const randomAnimeQueue: { id: number }[] = [];
// Singleton promise to prevent parallel refill requests (race condition fix)
let refillPromise: Promise<void> | null = null;

