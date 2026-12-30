import type { Anime } from '../types/anime';
import { setLocalStorageWithCleanup } from '../utils/localStorageQuota';
import { episodeMetadataService } from './episodeMetadataService';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const DEFAULT_TMDB_PROXY_BASE = 'https://yorumi-tmdb-proxy.sumagang-austhine.workers.dev/3';
const TMDB_PROXY_BASE = ((import.meta.env.VITE_TMDB_PROXY_URL as string | undefined) || DEFAULT_TMDB_PROXY_BASE).trim().replace(/\/+$/, '');
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';
const TOKEN_KEY = 'yorumi_tmdb_read_access_token';
const SETUP_COMPLETE_KEY = 'yorumi_tmdb_setup_complete';
const CACHE_PREFIX = 'yorumi_tmdb_cache_v7';
const CACHE_TTL = 24 * 60 * 60 * 1000;

type CachedValue<T> = {
    expiresAt: number;
    value: T;
};

export type TmdbSearchResult = {
    id: number;
    name?: string;
    original_name?: string;
    title?: string;
    original_title?: string;
    first_air_date?: string;
    release_date?: string;
    origin_country?: string[];
    original_language?: string;
    popularity?: number;
    genre_ids?: number[];
    media_type?: string;
    poster_path?: string;
    backdrop_path?: string;
    overview?: string;
    vote_average?: number;
};

export type TmdbSeason = {
    id: number;
    name: string;
    season_number: number;
    episode_count: number;
    air_date?: string | null;
};

export type TmdbTvDetails = {
    id: number;
    name?: string;
    original_name?: string;
    first_air_date?: string;
    seasons?: TmdbSeason[];
    overview?: string;
    poster_path?: string | null;
    backdrop_path?: string | null;
    vote_average?: number;
    status?: string;
    number_of_episodes?: number;
    genres?: Array<{ id: number; name: string }>;
    production_companies?: Array<{ id: number; name: string }>;
};

type TmdbMovieDetails = {
    id: number;
    title?: string;
    original_title?: string;
    release_date?: string;
    overview?: string;
    poster_path?: string | null;
    backdrop_path?: string | null;
    vote_average?: number;
    status?: string;
    genres?: Array<{ id: number; name: string }>;
    production_companies?: Array<{ id: number; name: string }>;
};

type TmdbConfig = {
    images?: Record<string, unknown>;
};

type TmdbTitleDetails = {
    name?: string;
    original_name?: string;
    title?: string;
    original_title?: string;
};

type TmdbLogo = {
    file_path?: string | null;
    iso_639_1?: string | null;
    vote_average?: number;
    width?: number;
};

export type TmdbEpisode = {
    id: number;
    name: string;
    overview: string;
    episode_number: number;
    season_number: number;
    still_path?: string | null;
    air_date?: string | null;
};

export type TmdbSeasonDetails = {
    _id: string;
    air_date: string;
    episodes: TmdbEpisode[];
    name: string;
    overview: string;
    id: number;
    poster_path: string | null;
    season_number: number;
};

type ValidateResult =
    | { ok: true }
    | { ok: false; reason: 'invalid_token' | 'forbidden' | 'timeout' | 'unreachable' | 'tmdb_error'; status?: number };

export type TmdbAnimeDiscoveryOptions = {
    page?: number;
    mediaType?: 'tv' | 'movie';
    sortBy?: string;
    genreId?: number;
    voteCountGte?: number;
    firstAirDateGte?: string;
    firstAirDateLte?: string;
};

const memoryCache = new Map<string, CachedValue<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();

const buildTmdbImageUrl = (path?: string | null, size = 'w300') => {
    const cleanPath = String(path || '').trim();
    if (!cleanPath) return '';
    if (/^https?:\/\//i.test(cleanPath)) return cleanPath;
    return `${TMDB_IMAGE_BASE}/${size}${cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`}`;
};

const encodeCacheKey = (key: string) => `${CACHE_PREFIX}:${encodeURIComponent(key)}`;

const readCachedValue = <T>(cacheKey: string): T | null => {
    const cached = memoryCache.get(cacheKey) as CachedValue<T> | undefined;
    if (cached && Date.now() < cached.expiresAt) return cached.value;
    if (cached) memoryCache.delete(cacheKey);

    try {
        const raw = localStorage.getItem(encodeCacheKey(cacheKey));
        if (!raw) return null;
        const parsed = JSON.parse(raw) as CachedValue<T>;
        if (!parsed || Date.now() >= Number(parsed.expiresAt || 0)) {
            localStorage.removeItem(encodeCacheKey(cacheKey));
            return null;
        }
        memoryCache.set(cacheKey, parsed);
        return parsed.value;
    } catch {
        return null;
    }
};

const writeCachedValue = <T>(cacheKey: string, value: T, ttl = CACHE_TTL) => {
    const payload: CachedValue<T> = { value, expiresAt: Date.now() + ttl };
    memoryCache.set(cacheKey, payload);
    try {
        setLocalStorageWithCleanup(encodeCacheKey(cacheKey), JSON.stringify(payload));
    } catch {
        // Keep the memory cache even if browser storage is unavailable or full.
    }
};

const normalizeTitle = (value: unknown) =>
    String(value || '')
        .toLowerCase()
        .replace(/\bseason\s*\d+\b/gi, ' ')
        .replace(/\b(?:the\s+)?final\s+season\b/gi, ' ')
        .replace(/\b\d+(st|nd|rd|th)\s*season\b/gi, ' ')
        .replace(/\bcour\s*\d+\b/gi, ' ')
        .replace(/\bpart\s*\d+\b/gi, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\s+/g, '');

const getYear = (value: unknown) => {
    const match = String(value || '').match(/\b(19|20)\d{2}\b/);
    return match ? Number(match[0]) : 0;
};

const readToken = () => {
    try {
        return localStorage.getItem(TOKEN_KEY)?.trim() || '';
    } catch {
        return '';
    }
};

const hasCompletedSetup = () => {
    try {
        return localStorage.getItem(SETUP_COMPLETE_KEY) === 'true';
    } catch {
        return false;
    }
};

const markSetupComplete = () => {
    try {
        localStorage.setItem(SETUP_COMPLETE_KEY, 'true');
    } catch {
        // Non-persistent storage can still continue for this session.
    }
};

const writeToken = (token: string) => {
    localStorage.setItem(TOKEN_KEY, token.trim());
    markSetupComplete();
    memoryCache.clear();
};

const clearToken = () => {
    try {
        localStorage.removeItem(TOKEN_KEY);
    } catch {
        // Ignore storage errors
    }
    memoryCache.clear();
};

const hasTmdbAccess = () => Boolean(readToken() || TMDB_PROXY_BASE);

const buildSignal = (timeoutMs: number) => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    return { signal: controller.signal, cleanup: () => window.clearTimeout(timeout) };
};

const tmdbFetch = async <T>(path: string, token = readToken(), cacheTtl = CACHE_TTL): Promise<T> => {
    const useDirectToken = Boolean(token);
    const useProxy = !useDirectToken && Boolean(TMDB_PROXY_BASE);
    if (!useDirectToken && !useProxy) throw new Error('TMDB token missing');

    const cacheScope = useDirectToken ? token : `proxy:${TMDB_PROXY_BASE}`;
    const cacheKey = `${cacheScope}:${path}${cacheTtl === CACHE_TTL ? '' : `:ttl-${cacheTtl}`}`;
    const cached = readCachedValue<T>(cacheKey);
    if (cached) return cached;

    const existingRequest = inFlightRequests.get(cacheKey) as Promise<T> | undefined;
    if (existingRequest) return existingRequest;

    const request = (async () => {
        const { signal, cleanup } = buildSignal(8000);
        try {
            const url = useDirectToken ? `${TMDB_BASE}${path}` : `${TMDB_PROXY_BASE}${path}`;
            const headers: Record<string, string> = { Accept: 'application/json' };
            if (useDirectToken) {
                headers.Authorization = `Bearer ${token}`;
            }
            const res = await fetch(url, { headers, signal });

            if (!res.ok) throw new Error(`TMDB ${res.status}`);

            const value = await res.json() as T;
            writeCachedValue(cacheKey, value, cacheTtl);
            return value;
        } finally {
            cleanup();
        }
    })();

    inFlightRequests.set(cacheKey, request);
    try {
        return await request;
    } finally {
        if (inFlightRequests.get(cacheKey) === request) {
            inFlightRequests.delete(cacheKey);
        }
    }
};

const scoreCandidate = (candidate: TmdbSearchResult, titleTokens: string[], targetYear: number) => {
    const candidateTitles = [candidate.name, candidate.original_name].map(normalizeTitle).filter(Boolean);
    let score = Number(candidate.popularity || 0) / 100;

    for (const target of titleTokens) {
        for (const title of candidateTitles) {
            if (title === target) score += 100;
            else if (title.includes(target) || target.includes(title)) score += 45;
        }
    }

    const year = getYear(candidate.first_air_date);
    if (targetYear && year) score += Math.max(0, 30 - Math.abs(year - targetYear) * 6);
    if (candidate.origin_country?.includes('JP') || candidate.original_language === 'ja') score += 80;
    
    // Yorumi is an anime app; heavily boost Animation genre (16) to prevent live-action dramas from winning
    if (candidate.genre_ids?.includes(16)) score += 200;

    return score;
};

const getAnimeTitles = (anime: Anime) => [
    anime.title_english,
    anime.title_romaji,
    anime.title,
    anime.title_japanese,
    ...(anime.synonyms || []),
].map((title) => String(title || '').trim()).filter(Boolean);

const getSeededTmdbId = (anime: Anime) => {
    const seeded = (anime as Anime & { tmdbId?: unknown; tmdb_id?: unknown }).tmdbId
        ?? (anime as Anime & { tmdbId?: unknown; tmdb_id?: unknown }).tmdb_id;
    const parsed = Number(seeded);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const getAnimeDetailsCacheKey = (anime: Anime) => {
    const ids = [anime.id, anime.mal_id, getSeededTmdbId(anime)].filter(Boolean).join(':');
    const titles = getAnimeTitles(anime).slice(0, 4).join('|');
    return `anime-details:${ids}:${anime.year || ''}:${titles}`;
};

const resolveTvDetails = async (anime: Anime): Promise<TmdbTvDetails | null> => {
    if (String(anime.type || '').toUpperCase() === 'MOVIE') return null;
    const detailsCacheKey = getAnimeDetailsCacheKey(anime);
    const cachedDetails = readCachedValue<TmdbTvDetails | null>(detailsCacheKey);
    if (cachedDetails) return cachedDetails;

    const seededTmdbId = getSeededTmdbId(anime);
    if (seededTmdbId) {
        const details = await tmdbFetch<TmdbTvDetails>(`/tv/${seededTmdbId}?language=en-US`).catch(() => null);
        writeCachedValue(detailsCacheKey, details);
        return details;
    }

    const titles = getAnimeTitles(anime);
    const titleTokens = [...new Set(titles.map(normalizeTitle).filter(Boolean))];
    if (titleTokens.length === 0) return null;

    const targetYear = Number(anime.year || 0);
    const queries = [...new Set(titles.slice(0, 4).map((title) => title
        .replace(/\bseason\s*\d+\b/gi, ' ')
        .replace(/\b(?:the\s+)?final\s+season\b/gi, ' ')
        .replace(/\b\d+(st|nd|rd|th)\s*season\b/gi, ' ')
        .replace(/\bcour\s*\d+\b/gi, ' ')
        .replace(/\bpart\s*\d+\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    ).filter(Boolean))];

    const candidates: TmdbSearchResult[] = [];
    for (const query of queries) {
        const params = new URLSearchParams({ query, include_adult: 'false', language: 'en-US' });
        // Removed strict `first_air_date_year` filtering so we can find parent franchises that started years earlier
        const result = await tmdbFetch<{ results?: TmdbSearchResult[] }>(`/search/tv?${params.toString()}`).catch(() => null);
        candidates.push(...(result?.results || []));
    }

    const best = candidates
        .filter((candidate, index, array) => array.findIndex((item) => item.id === candidate.id) === index)
        .sort((a, b) => scoreCandidate(b, titleTokens, targetYear) - scoreCandidate(a, titleTokens, targetYear))[0];

    if (!best) return null;

    const details = await tmdbFetch<TmdbTvDetails>(`/tv/${best.id}?language=en-US`).catch(() => null);
    writeCachedValue(detailsCacheKey, details);
    return details;
};

const resolveMovieDetails = async (anime: Anime): Promise<TmdbMovieDetails | null> => {
    const detailsCacheKey = `movie-${getAnimeDetailsCacheKey(anime)}`;
    const cachedDetails = readCachedValue<TmdbMovieDetails | null>(detailsCacheKey);
    if (cachedDetails) return cachedDetails;

    const seededTmdbId = getSeededTmdbId(anime);
    if (seededTmdbId) {
        const details = await tmdbFetch<TmdbMovieDetails>(`/movie/${seededTmdbId}?language=en-US`).catch(() => null);
        writeCachedValue(detailsCacheKey, details);
        return details;
    }

    const titles = getAnimeTitles(anime);
    const titleTokens = [...new Set(titles.map(normalizeTitle).filter(Boolean))];
    if (titleTokens.length === 0) return null;

    const targetYear = Number(anime.year || 0);
    const queries = [...new Set(titles.slice(0, 3).map((title) => title.trim()).filter(Boolean))];

    const candidates: TmdbSearchResult[] = [];
    for (const query of queries) {
        const params = new URLSearchParams({ query, include_adult: 'false', language: 'en-US' });
        const result = await tmdbFetch<{ results?: TmdbSearchResult[] }>(`/search/movie?${params.toString()}`).catch(() => null);
        candidates.push(...(result?.results || []));
    }

    const best = candidates
        .filter((candidate, index, array) => array.findIndex((item) => item.id === candidate.id) === index)
        .sort((a, b) => scoreCandidate(b, titleTokens, targetYear) - scoreCandidate(a, titleTokens, targetYear))[0];

    if (!best) return null;

    const details = await tmdbFetch<TmdbMovieDetails>(`/movie/${best.id}?language=en-US`).catch(() => null);
    writeCachedValue(detailsCacheKey, details);
    return details;
};

const probeImageUrl = async (url: string): Promise<string | null> => {
    const clean = String(url || '').trim();
    if (!clean) return null;
    const cacheKey = `probe:${clean}`;
    const cached = readCachedValue<boolean>(cacheKey);
    if (cached !== null) return cached ? clean : null;

    const { signal, cleanup } = buildSignal(4000);
    try {
        const res = await fetch(clean, { method: 'HEAD', signal });
        const contentType = res.headers.get('content-type') || '';
        const ok = res.ok && (!contentType || contentType.toLowerCase().startsWith('image/'));
        writeCachedValue(cacheKey, ok, ok ? CACHE_TTL : 60 * 60 * 1000);
        return ok ? clean : null;
    } catch {
        return null;
    } finally {
        cleanup();
    }
};

const resolveFallbackArtwork = async (anime: Anime, kind: 'backdrop' | 'logo'): Promise<string | null> => {
    const anizip = await episodeMetadataService.getEpisodeMetadata(anime.id, anime.mal_id).catch(() => null);
    if (anizip?.imdbId) {
        const metahubUrl = kind === 'logo'
            ? `https://images.metahub.space/logo/medium/${anizip.imdbId}/img`
            : `https://images.metahub.space/background/large/${anizip.imdbId}/img`;
        const verified = await probeImageUrl(metahubUrl);
        if (verified) return verified;
    }

    if (kind === 'logo') {
        return anizip?.logo || null;
    }

    if (anizip?.backdrop) return anizip.backdrop;
    if (anizip?.banner) return anizip.banner;

    // For brand-new seasonal anime without TVDB/Metahub fanart yet, use HD 1280x720 YouTube trailer frame
    // instead of stretching a vertical portrait poster across a widescreen monitor.
    const ytId = anime.trailer?.site?.toLowerCase() === 'youtube' ? anime.trailer.id : undefined;
    if (ytId) {
        const ytHd = await probeImageUrl(`https://i.ytimg.com/vi/${ytId}/maxresdefault.jpg`);
        if (ytHd) return ytHd;
    }
    return null;
};

export const tmdbService = {
    async getStudioLogo(name: string): Promise<string | null> {
        if (!hasTmdbAccess() || !name.trim()) return null;
        const cacheKey = `studio-logo-v1:${name.trim().toLowerCase()}`;
        const cached = readCachedValue<string>(cacheKey);
        if (cached) return cached;
        const params = new URLSearchParams({ query: name.trim(), page: '1' });
        const result = await tmdbFetch<{ results?: Array<{ name: string; logo_path?: string | null }> }>(`/search/company?${params.toString()}`);
        const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
        const company = result.results?.find((item) => normalized(item.name) === normalized(name));
        const url = company?.logo_path ? buildTmdbImageUrl(company.logo_path, 'w500') : null;
        if (url) writeCachedValue(cacheKey, url);
        return url;
    },
    getToken: readToken,

    imgUrl(path?: string | null, size = 'w300') {
        return buildTmdbImageUrl(path, size);
    },

    hasToken() {
        return Boolean(readToken());
    },

    hasCompletedSetup() {
        return hasCompletedSetup();
    },

    completeSetupWithoutToken() {
        markSetupComplete();
    },

    saveToken(token: string) {
        writeToken(token);
    },

    clearToken() {
        clearToken();
    },

    hasProxy() {
        return Boolean(TMDB_PROXY_BASE);
    },

    async validateToken(token: string): Promise<ValidateResult> {
        const trimmed = token.trim();
        if (!trimmed) return { ok: false, reason: 'invalid_token' };

        const { signal, cleanup } = buildSignal(7000);
        try {
            const config = await fetch(`${TMDB_BASE}/configuration`, {
                headers: { Authorization: `Bearer ${trimmed}`, Accept: 'application/json' },
                signal,
            });

            if (config.status === 401) return { ok: false, reason: 'invalid_token' };
            if (config.status === 403) return { ok: false, reason: 'forbidden' };
            if (!config.ok) return { ok: false, reason: 'tmdb_error', status: config.status };

            await config.json() as TmdbConfig;
            return { ok: true };
        } catch (error) {
            const name = error instanceof Error ? error.name : '';
            return { ok: false, reason: name === 'AbortError' ? 'timeout' : 'unreachable' };
        } finally {
            cleanup();
        }
    },

    async getTvDetailsForAnime(anime: Anime): Promise<TmdbTvDetails | null> {
        return resolveTvDetails(anime);
    },

    async getAnimeByTmdbId(tmdbId: number, format?: string): Promise<Anime | null> {
        const id = Number(tmdbId);
        if (!Number.isFinite(id) || id <= 0) return null;
        const movieFirst = String(format || '').toUpperCase() === 'MOVIE';
        const tv = movieFirst
            ? null
            : await tmdbFetch<TmdbTvDetails>(`/tv/${id}?language=en-US`).catch(() => null);
        const movie = tv
            ? null
            : await tmdbFetch<TmdbMovieDetails>(`/movie/${id}?language=en-US`).catch(() => null);
        const fallbackTv = !tv && !movie && movieFirst
            ? await tmdbFetch<TmdbTvDetails>(`/tv/${id}?language=en-US`).catch(() => null)
            : null;
        const payload = tv || movie || fallbackTv;
        if (!payload) return null;

        const isMovie = Boolean(movie);
        const tvPayload = payload as TmdbTvDetails;
        const moviePayload = payload as TmdbMovieDetails;
        const date = isMovie ? moviePayload.release_date : tvPayload.first_air_date;
        const title = isMovie
            ? moviePayload.title || moviePayload.original_title
            : tvPayload.name || tvPayload.original_name;
        const originalTitle = isMovie ? moviePayload.original_title : tvPayload.original_name;
        const status = String(payload.status || '').toUpperCase().replace(/\s+/g, '_') || 'UNKNOWN';

        return {
            id: 0,
            mal_id: 0,
            tmdbId: id,
            source: 'tmdb',
            title: title || 'Unknown',
            title_english: title || 'Unknown',
            title_romaji: originalTitle || title || 'Unknown',
            title_japanese: originalTitle,
            images: {
                jpg: {
                    image_url: buildTmdbImageUrl(payload.poster_path, 'w500'),
                    large_image_url: buildTmdbImageUrl(payload.poster_path, 'w780'),
                },
            },
            anilist_cover_image: buildTmdbImageUrl(payload.poster_path, 'w780'),
            anilist_banner_image: buildTmdbImageUrl(payload.backdrop_path, 'w1280'),
            synopsis: payload.overview || '',
            score: payload.vote_average ? Math.round(payload.vote_average * 10) / 10 : 0,
            status,
            type: isMovie ? 'MOVIE' : 'TV',
            episodes: isMovie ? 1 : tvPayload.number_of_episodes || null,
            year: date ? Number(date.slice(0, 4)) || undefined : undefined,
            aired: { from: date || undefined, string: date ? date.slice(0, 4) : undefined },
            genres: (payload.genres || []).map((genre) => ({ mal_id: genre.id, name: genre.name })),
            studios: (payload.production_companies || []).map((company) => ({ mal_id: company.id, name: company.name })),
            countryOfOrigin: 'JP',
        };
    },

    getCachedBackdropForAnime(anime: Partial<Anime> | null | undefined, size: 'w780' | 'w1280' | 'original' = 'original'): string | null {
        if (!anime) return null;
        if (!hasTmdbAccess()) {
            const anizip = episodeMetadataService.getCachedEpisodeMetadata(anime.id, anime.mal_id);
            return anizip?.backdrop || anizip?.banner || null;
        }
        for (const key of [
            anime.id ? `al:${anime.id}` : '',
            anime.mal_id ? `mal:${anime.mal_id}` : '',
            getSeededTmdbId(anime as Anime) ? `tmdb:${getSeededTmdbId(anime as Anime)}` : '',
            ...([anime.title_english, anime.title_romaji, anime.title].map((t) => {
                const norm = normalizeTitle(t);
                return norm ? `title:${norm}` : '';
            })),
        ].filter(Boolean)) {
            const cachedPath = readCachedValue<string>(`backdrop-path:${key}`);
            if (cachedPath) {
                return buildTmdbImageUrl(cachedPath, size);
            }
        }
        const isMovie = String(anime.type || '').toUpperCase() === 'MOVIE';
        const detailsCacheKey = isMovie
            ? `movie-${getAnimeDetailsCacheKey(anime as Anime)}`
            : getAnimeDetailsCacheKey(anime as Anime);
        const cachedDetails = readCachedValue<TmdbTvDetails | TmdbMovieDetails | null>(detailsCacheKey);
        if (cachedDetails?.backdrop_path) {
            return buildTmdbImageUrl(cachedDetails.backdrop_path, size);
        }
        const anizip = episodeMetadataService.getCachedEpisodeMetadata(anime.id, anime.mal_id);
        if (anizip?.imdbId) {
            const metahubUrl = `https://images.metahub.space/background/large/${anizip.imdbId}/img`;
            if (readCachedValue<boolean>(`probe:${metahubUrl}`) === true) {
                return metahubUrl;
            }
        }
        return anizip?.backdrop || anizip?.banner || null;
    },

    getCachedPosterForAnime(anime: Partial<Anime> | null | undefined, size: 'w500' | 'w780' | 'original' = 'w780'): string | null {
        if (!anime || !hasTmdbAccess()) return null;
        for (const key of [
            anime.id ? `al:${anime.id}` : '',
            anime.mal_id ? `mal:${anime.mal_id}` : '',
            getSeededTmdbId(anime as Anime) ? `tmdb:${getSeededTmdbId(anime as Anime)}` : '',
            ...([anime.title_english, anime.title_romaji, anime.title].map((t) => {
                const norm = normalizeTitle(t);
                return norm ? `title:${norm}` : '';
            })),
        ].filter(Boolean)) {
            const cachedPath = readCachedValue<string>(`poster-path:${key}`);
            if (cachedPath) {
                return buildTmdbImageUrl(cachedPath, size);
            }
        }
        const isMovie = String(anime.type || '').toUpperCase() === 'MOVIE';
        const detailsCacheKey = isMovie
            ? `movie-${getAnimeDetailsCacheKey(anime as Anime)}`
            : getAnimeDetailsCacheKey(anime as Anime);
        const cachedDetails = readCachedValue<TmdbTvDetails | TmdbMovieDetails | null>(detailsCacheKey);
        if (cachedDetails?.poster_path) {
            return buildTmdbImageUrl(cachedDetails.poster_path, size);
        }
        return null;
    },

    async getPosterForAnime(anime: Anime, size: 'w500' | 'w780' | 'original' = 'w780'): Promise<string | null> {
        const cachedUrl = this.getCachedPosterForAnime(anime, size);
        if (cachedUrl) return cachedUrl;
        if (!hasTmdbAccess()) return null;

        const isMovie = String(anime.type || '').toUpperCase() === 'MOVIE';
        const details = isMovie ? await resolveMovieDetails(anime) : await resolveTvDetails(anime);
        const chosenPath = details?.poster_path || null;
        if (chosenPath && details?.id) {
            for (const key of [
                anime.id ? `al:${anime.id}` : '',
                anime.mal_id ? `mal:${anime.mal_id}` : '',
                details.id ? `tmdb:${details.id}` : '',
                ...([anime.title_english, anime.title_romaji, anime.title].map((t) => {
                    const norm = normalizeTitle(t);
                    return norm ? `title:${norm}` : '';
                })),
            ].filter(Boolean)) {
                writeCachedValue(`poster-path:${key}`, chosenPath);
            }
            return buildTmdbImageUrl(chosenPath, size);
        }
        return null;
    },

    async getTrailerKeyForAnime(anime: Anime): Promise<string | null> {
        if (!anime) return null;
        if (anime.trailer?.id && (!anime.trailer.site || anime.trailer.site.toLowerCase() === 'youtube')) {
            return anime.trailer.id;
        }

        const cacheKeys = [
            anime.id ? `al:${anime.id}` : '',
            anime.mal_id ? `mal:${anime.mal_id}` : '',
            getSeededTmdbId(anime) ? `tmdb:${getSeededTmdbId(anime)}` : '',
            ...([anime.title_english, anime.title_romaji, anime.title].map((t) => {
                const norm = normalizeTitle(t);
                return norm ? `title:${norm}` : '';
            })),
        ].filter(Boolean);

        for (const key of cacheKeys) {
            const cached = readCachedValue<string | null>(`trailer-key:${key}`);
            if (typeof cached === 'string' && cached.length > 0) return cached;
        }

        const saveTrailer = (videoKey: string) => {
            for (const key of cacheKeys) {
                writeCachedValue(`trailer-key:${key}`, videoKey);
            }
            return videoKey;
        };

        // 1. Try TMDB official YouTube trailers / teasers (fast & works for movies + TV)
        if (hasTmdbAccess()) {
            const isMovie = String(anime.type || '').toUpperCase() === 'MOVIE';
            const details = isMovie
                ? await resolveMovieDetails(anime).catch(() => null)
                : await resolveTvDetails(anime).catch(() => null);
            const mediaPath = isMovie ? 'movie' : 'tv';
            if (details?.id) {
                const videos = await tmdbFetch<{
                    results?: Array<{ key?: string; site?: string; type?: string; official?: boolean }>;
                }>(`/${mediaPath}/${details.id}/videos?include_video_language=en,ja,null`).catch(() => null);
                const ytList = (videos?.results || []).filter(
                    (v) => v?.key && String(v.site || '').toLowerCase() === 'youtube'
                );
                const typeRank = (t?: string) => {
                    const lower = String(t || '').toLowerCase();
                    if (lower === 'trailer') return 3;
                    if (lower === 'teaser') return 2;
                    if (lower === 'clip') return 1;
                    return 0;
                };
                const picked = [...ytList].sort(
                    (a, b) =>
                        (b.official ? 1 : 0) - (a.official ? 1 : 0)
                        || typeRank(b.type) - typeRank(a.type)
                )[0];
                if (picked?.key) {
                    return saveTrailer(picked.key);
                }
            }
        }

        // 2. Fall back to AniList GraphQL trailer field
        try {
            const numericId = Number(anime.id || 0);
            const numericMalId = Number(anime.mal_id || 0);
            const searchTitle = String(anime.title_romaji || anime.title_english || anime.title || '').trim();
            const query = numericId > 0
                ? 'query($id:Int){Media(id:$id,type:ANIME){trailer{id site}}}'
                : numericMalId > 0
                    ? 'query($idMal:Int){Media(idMal:$idMal,type:ANIME){trailer{id site}}}'
                    : searchTitle
                        ? 'query($search:String){Media(search:$search,type:ANIME){trailer{id site}}}'
                        : '';
            if (query) {
                const variables = numericId > 0
                    ? { id: numericId }
                    : numericMalId > 0
                        ? { idMal: numericMalId }
                        : { search: searchTitle };
                const res = await fetch('https://graphql.anilist.co', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({ query, variables }),
                });
                if (res.ok) {
                    const json = (await res.json()) as {
                        data?: { Media?: { trailer?: { id?: string; site?: string } | null } | null };
                    };
                    const tr = json.data?.Media?.trailer;
                    if (tr?.id && (!tr.site || tr.site.toLowerCase() === 'youtube')) {
                        return saveTrailer(tr.id);
                    }
                }
            }
        } catch {
            // Ignore AniList fallback errors
        }

        return null;
    },

    async getBackdropForAnime(anime: Anime, size: 'w780' | 'w1280' | 'original' = 'original'): Promise<string | null> {
        const cachedUrl = this.getCachedBackdropForAnime(anime, size);
        if (cachedUrl) return cachedUrl;

        if (!hasTmdbAccess()) {
            return resolveFallbackArtwork(anime, 'backdrop');
        }

        const isMovie = String(anime.type || '').toUpperCase() === 'MOVIE';
        const details = isMovie ? await resolveMovieDetails(anime) : await resolveTvDetails(anime);
        const mediaPath = isMovie ? 'movie' : 'tv';
        if (!details?.id) {
            return resolveFallbackArtwork(anime, 'backdrop');
        }

        let chosenPath: string | null = details.backdrop_path || null;

        if (!chosenPath) {
            const images = await tmdbFetch<{ backdrops?: TmdbLogo[] }>(
                `/${mediaPath}/${details.id}/images?include_image_language=en,ja,null`
            ).catch(() => null);
            const backdrops = images?.backdrops || [];
            const selected = [...backdrops].sort((a, b) =>
                (a.iso_639_1 === null ? 1 : 0) - (b.iso_639_1 === null ? 1 : 0)
                || Number(b.vote_average || 0) - Number(a.vote_average || 0)
                || Number(b.width || 0) - Number(a.width || 0)
            )[0];
            chosenPath = selected?.file_path || null;
        }

        if (chosenPath) {
            for (const key of [
                anime.id ? `al:${anime.id}` : '',
                anime.mal_id ? `mal:${anime.mal_id}` : '',
                details.id ? `tmdb:${details.id}` : '',
                ...([anime.title_english, anime.title_romaji, anime.title].map((t) => {
                    const norm = normalizeTitle(t);
                    return norm ? `title:${norm}` : '';
                })),
            ].filter(Boolean)) {
                writeCachedValue(`backdrop-path:${key}`, chosenPath);
            }
            return buildTmdbImageUrl(chosenPath, size);
        }

        return resolveFallbackArtwork(anime, 'backdrop');
    },

    async getLogoForAnime(anime: Anime, size: 'w300' | 'w500' | 'original' = 'w500'): Promise<string | null> {
        if (!hasTmdbAccess()) {
            return resolveFallbackArtwork(anime, 'logo');
        }
        const isMovie = String(anime.type || '').toUpperCase() === 'MOVIE';
        const details = isMovie ? await resolveMovieDetails(anime) : await resolveTvDetails(anime);
        const mediaPath = isMovie ? 'movie' : 'tv';
        if (!details?.id) {
            return resolveFallbackArtwork(anime, 'logo');
        }

        const images = await tmdbFetch<{ logos?: TmdbLogo[] }>(
            `/${mediaPath}/${details.id}/images?include_image_language=en,ja,null`
        ).catch(() => null);
        const logos = images?.logos || [];
        const languageRank = (language?: string | null) => language === 'en' ? 3 : language === 'ja' ? 2 : 1;
        const selected = [...logos].sort((a, b) =>
            languageRank(b.iso_639_1) - languageRank(a.iso_639_1)
            || Number(b.vote_average || 0) - Number(a.vote_average || 0)
            || Number(b.width || 0) - Number(a.width || 0)
        )[0];

        if (selected?.file_path) {
            return buildTmdbImageUrl(selected.file_path, size);
        }
        return resolveFallbackArtwork(anime, 'logo');
    },

    async getTvSeasonsForAnime(anime: Anime): Promise<TmdbSeason[]> {
        const details = await resolveTvDetails(anime);
        return (details?.seasons || []).filter((season) => Number(season.season_number) > 0);
    },

    getCachedTvSeasonEpisodes(tmdbId: string | number, seasonNumber: number): TmdbEpisode[] | null {
        const token = readToken();
        const cacheScope = token || (TMDB_PROXY_BASE ? `proxy:${TMDB_PROXY_BASE}` : '');
        if (!cacheScope || !tmdbId || !seasonNumber) return null;
        const path = `/tv/${tmdbId}/season/${seasonNumber}?language=en-US`;
        const seasonData = readCachedValue<TmdbSeasonDetails>(`${cacheScope}:${path}`);
        return seasonData?.episodes || null;
    },

    async getTvSeasonEpisodes(tmdbId: string | number, seasonNumber: number): Promise<TmdbEpisode[]> {
        if (!tmdbId || !seasonNumber) return [];
        const seasonData = await tmdbFetch<TmdbSeasonDetails>(`/tv/${tmdbId}/season/${seasonNumber}?language=en-US`).catch(() => null);
        return seasonData?.episodes || [];
    },

    async searchMulti(query: string, page = 1): Promise<TmdbSearchResult[]> {
        const params = new URLSearchParams({
            query,
            page: String(Math.max(1, Math.floor(page))),
            include_adult: 'false',
            language: 'en-US',
        });
        const result = await tmdbFetch<{ results?: TmdbSearchResult[] }>(`/search/multi?${params.toString()}`).catch(() => null);
        return (result?.results || []).filter((r) => r.media_type !== 'person');
    },

    async discoverAnime(options: TmdbAnimeDiscoveryOptions = {}): Promise<TmdbSearchResult[]> {
        const mediaType = options.mediaType || 'tv';
        const params = new URLSearchParams({
            page: String(Math.max(1, Math.floor(options.page || 1))),
            include_adult: 'false',
            language: 'en-US',
            sort_by: options.sortBy || 'popularity.desc',
            with_original_language: 'ja',
            with_genres: options.genreId && options.genreId !== 16 ? `16,${options.genreId}` : '16',
        });
        if (options.firstAirDateGte) {
            params.set(mediaType === 'movie' ? 'primary_release_date.gte' : 'first_air_date.gte', options.firstAirDateGte);
        }
        if (options.firstAirDateLte) {
            params.set(mediaType === 'movie' ? 'primary_release_date.lte' : 'first_air_date.lte', options.firstAirDateLte);
        }
        if (options.voteCountGte && options.voteCountGte > 0) {
            params.set('vote_count.gte', String(Math.floor(options.voteCountGte)));
        }
        const result = await tmdbFetch<{ results?: TmdbSearchResult[] }>(
            `/discover/${mediaType}?${params.toString()}`
        ).catch(() => null);
        return (result?.results || []).map((item) => ({ ...item, media_type: mediaType }));
    },

    async getTrendingAnime(page = 1): Promise<TmdbSearchResult[]> {
        const params = new URLSearchParams({
            page: String(Math.max(1, Math.floor(page))),
            language: 'en-US',
        });
        const [tv, movies] = await Promise.all([
            tmdbFetch<{ results?: TmdbSearchResult[] }>(`/trending/tv/week?${params.toString()}`).catch(() => null),
            tmdbFetch<{ results?: TmdbSearchResult[] }>(`/trending/movie/week?${params.toString()}`).catch(() => null),
        ]);
        return [
            ...(tv?.results || []).map((item) => ({ ...item, media_type: 'tv' })),
            ...(movies?.results || []).map((item) => ({ ...item, media_type: 'movie' })),
        ]
            .filter(this.isAnimeContent)
            .sort((a, b) => Number(b.popularity || 0) - Number(a.popularity || 0));
    },

    async getDailyTrendingAnime(limit = 10): Promise<TmdbSearchResult[]> {
        if (!hasTmdbAccess()) return [];
        const items: TmdbSearchResult[] = [];
        const seen = new Set<string>();
        // Trending includes all genres; inspect successive pages until we have
        // enough Japanese animation, preserving TMDB's daily ranking order.
        for (let page = 1; page <= 10 && items.length < limit; page++) {
            const result = await tmdbFetch<{ results?: TmdbSearchResult[] }>(`/trending/all/day?language=en-US&page=${page}`, readToken(), 10 * 60 * 1000).catch((error) => {
                if (items.length === 0) throw error;
                return null;
            });
            if (!result) break;
            for (const item of result.results || []) {
                if ((item.media_type !== 'tv' && item.media_type !== 'movie') || !this.isAnimeContent(item)) continue;
                const key = `${item.media_type}:${item.id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                items.push(item);
                if (items.length >= limit) break;
            }
            if (!result.results?.length) break;
        }
        return items;
    },

    async resolveAbsoluteEpisode(tmdbId: string | number, absoluteEpisode: number): Promise<{ season_number: number; episode_number: number } | null> {
        const details = await tmdbFetch<TmdbTvDetails>(`/tv/${tmdbId}?language=en-US`).catch(() => null);
        if (!details || !details.seasons) return null;

        let remaining = absoluteEpisode;
        const validSeasons = details.seasons.filter(s => s.season_number > 0).sort((a, b) => a.season_number - b.season_number);

        for (const season of validSeasons) {
            if (remaining <= season.episode_count) {
                return { season_number: season.season_number, episode_number: remaining };
            }
            remaining -= season.episode_count;
        }
        return null;
    },

    async resolveTvEpisodeThumbnails(tmdbId: string | number): Promise<Map<number, string>> {
        const map = new Map<number, string>();
        const details = await tmdbFetch<TmdbTvDetails>(`/tv/${tmdbId}?language=en-US`).catch(() => null);
        if (!details || !details.seasons) return map;

        const validSeasons = details.seasons.filter(s => s.season_number > 0).sort((a, b) => a.season_number - b.season_number);
        let absoluteCounter = 1;

        for (const season of validSeasons) {
            const seasonData = await tmdbFetch<TmdbSeasonDetails>(`/tv/${tmdbId}/season/${season.season_number}?language=en-US`).catch(() => null);
            if (seasonData && seasonData.episodes) {
                const sortedEps = [...seasonData.episodes].sort((a, b) => a.episode_number - b.episode_number);
                for (const ep of sortedEps) {
                    if (ep.still_path) {
                        const compact = typeof window !== 'undefined' && window.innerWidth < 768 && window.devicePixelRatio <= 2;
                        map.set(absoluteCounter, buildTmdbImageUrl(ep.still_path, compact ? 'w300' : 'w780'));
                    }
                    absoluteCounter++;
                }
            } else {
                absoluteCounter += season.episode_count;
            }
        }
        return map;
    },

    isAnimeContent(item: TmdbSearchResult): boolean {
        const lang = item.original_language;
        const countries = item.origin_country || [];
        const genreIds = item.genre_ids || [];
        const hasAnimation = genreIds.includes(16);
        return hasAnimation && (lang === 'ja' || countries.includes('JP'));
    }
};
