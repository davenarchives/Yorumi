import { uniqueSeries } from '../../utils/seriesIdentity';
import { animeService } from '../../services/animeService';
import { mangaService } from '../../services/mangaService';
import { tmdbService } from '../../services/tmdbService';
import type { TitleLanguage } from '../../context/TitleLanguageContext';
import { getDisplayTitle, getSecondaryTitle } from '../../utils/titleLanguage';
import type { Anime } from '../../types/anime';
import type { Manga } from '../../types/manga';
import type { LightNovel } from '../../types/ln';
import { API_BASE, USES_LOCAL_SOURCES } from '../../config/api';
import { getAnimeDetailsRouteId } from '../../utils/animeNavigation';
import {
    matchesSearchTitle,
    resolveSearchAlias,
    scoreSearchRelevance,
    suggestSearchCorrection,
} from '../../utils/searchIntelligence';
import { storage } from '../../utils/storage';
import {
    searchAniListSingleGroup,
    searchMangaDexFallback,
    searchUnifiedAniList,
} from '../../platform/sources/anilistSearch';
import { POPULAR_CHINESE_NOVELS, POPULAR_KOREAN_NOVELS } from '../../services/lnData';

export type SearchGroup = 'anime' | 'manga' | 'ln';
export type SearchGroupStatus = 'idle' | 'loading' | 'success' | 'empty' | 'offline' | 'error';

export interface SearchGroupOutcome {
    items: SearchPreviewItem[];
    status: SearchGroupStatus;
    error?: string;
    fromCache?: boolean;
}

export interface SearchPreviewItem {
    id: string | number;
    title: string;
    subtitle: string;
    image: string;
    date: string | number | undefined;
    type: string | undefined;
    duration: string | null;
    score?: number;
    status?: string;
    nextAiringEpisode?: { episode: number; timeUntilAiring: number };
    latestEpisode?: number;
    episodes?: number | null;
    url: string;
    manga?: any;
    ln?: any;
    raw?: any;
}

export const getAnimeSearchSeed = (item: SearchPreviewItem): Anime => {
    const raw = (item.raw || item.manga || {}) as Partial<Anime> & Record<string, unknown>;
    const tmdbMatch = item.url.match(/\/anime\/details\/tmdb-(\d+)/i);
    const tmdbId = Number(raw.tmdbId || tmdbMatch?.[1] || 0);
    const isTmdb = Number.isFinite(tmdbId) && tmdbId > 0;
    const anilistId = Number(raw.id || (!isTmdb ? item.id : 0) || 0);
    const malId = Number(raw.mal_id || 0);

    return {
        ...(raw as Partial<Anime>),
        id: Number.isFinite(anilistId) && anilistId > 0 ? anilistId : 0,
        mal_id: Number.isFinite(malId) && malId > 0 ? malId : 0,
        tmdbId: isTmdb ? tmdbId : undefined,
        source: Number.isFinite(anilistId) && anilistId > 0 ? 'anilist' : (isTmdb ? 'tmdb' : 'anilist'),
        title: raw.title || item.title,
        title_english: raw.title_english || item.title,
        title_romaji: raw.title_romaji || item.subtitle || item.title,
        type: String(raw.type || item.type || 'TV'),
        score: Number(raw.score || item.score || 0),
        status: String(raw.status || item.status || 'Unknown'),
        episodes: Number(raw.episodes || item.episodes || 0) || null,
        images: raw.images || {
            jpg: {
                image_url: item.image,
                large_image_url: item.image,
            },
        },
    } as Anime;
};

type PreviewAnime = Anime & {
    year?: string | number;
    anilist_cover_image?: string;
};

type PreviewManga = Manga & {
    latestChapter?: string;
};

const PREVIEW_CACHE_TTL_MS = 3 * 60 * 1000;
const PREVIEW_STALE_TTL_MS = 15 * 60 * 1000;
const previewCache = new Map<string, { data: SearchPreviewItem[]; expiresAt: number; staleUntil: number }>();
const inflightPreview = new Map<string, Promise<SearchPreviewItem[]>>();

const isBrowserOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

const getPreviewCacheKey = (group: SearchGroup, rawQuery: string, language: TitleLanguage, limit: number) => {
    const vault = group === 'ln' ? 'false' : String(sessionStorage.getItem('_yrm_vlt_s') === 'unlocked');
    return `${group}:${vault}:${language}:${limit}:${rawQuery.trim().toLowerCase()}`;
};

const rankAndDedupePreview = (rawQuery: string, items: SearchPreviewItem[]): SearchPreviewItem[] => {
    const original = rawQuery.trim();
    const scoreOf = (item: SearchPreviewItem) => {
        const source = item.raw ?? item.manga ?? item.ln;
        const alternatives = [source?.synonyms, source?.title_synonyms, source?.altNames].flatMap(
            (list) => (Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : [])
        );
        return scoreSearchRelevance(
            original,
            item.title,
            item.subtitle,
            source?.title,
            source?.title_english,
            source?.title_romaji,
            source?.title_native,
            source?.title_japanese,
            ...alternatives
        );
    };

    const scored = items.map((item, idx) => ({ item, score: scoreOf(item), idx }));
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

    return uniqueSeries(
        scored.map(({ item }) => {
            const source = item.raw ?? item.manga ?? item.ln;
            const aliases = [
                source?.title,
                source?.title_english,
                source?.title_romaji,
                source?.title_native,
                ...(Array.isArray(source?.synonyms) ? source.synonyms : []),
            ].filter((name): name is string => typeof name === 'string');
            return { id: item.id, title: item.title, aliases, item };
        })
    ).map((row) => row.item);
};

const getLocalLibraryMatches = (
    group: SearchGroup,
    rawQuery: string,
    limit: number,
): SearchPreviewItem[] => {
    const query = rawQuery.trim();
    if (query.length < 2) return [];
    const out: SearchPreviewItem[] = [];

    try {
        if (group === 'anime') {
            for (const entry of storage.getWatchList()) {
                if (scoreSearchRelevance(query, entry.title) <= 0) continue;
                const routeId = getAnimeDetailsRouteId({
                    id: entry.anilistId || entry.id,
                    mal_id: entry.malId,
                    scraperId: entry.scraperId,
                });
                if (!routeId) continue;
                out.push({
                    id: routeId,
                    title: entry.title,
                    subtitle: entry.type || 'TV',
                    image: entry.image || '',
                    date: undefined,
                    type: entry.type || 'TV',
                    duration: null,
                    score: entry.score,
                    status: entry.mediaStatus,
                    episodes: entry.totalCount || null,
                    url: `/anime/details/${encodeURIComponent(routeId)}`,
                    raw: {
                        id: Number(entry.anilistId || entry.id) || 0,
                        mal_id: Number(entry.malId || 0) || 0,
                        scraperId: entry.scraperId,
                        title: entry.title,
                        title_english: entry.title,
                        type: entry.type || 'TV',
                        score: entry.score || 0,
                        status: entry.mediaStatus || 'UNKNOWN',
                        episodes: entry.totalCount || null,
                        images: { jpg: { image_url: entry.image, large_image_url: entry.image } },
                    },
                });
            }
        } else if (group === 'manga') {
            for (const entry of storage.getReadList()) {
                if (scoreSearchRelevance(query, entry.title) <= 0) continue;
                out.push({
                    id: entry.id,
                    title: entry.title,
                    subtitle: entry.type || 'Manga',
                    image: entry.image || '',
                    date: '',
                    type: entry.type || 'MANGA',
                    duration: null,
                    score: entry.score,
                    url: `/manga/details/${encodeURIComponent(String(entry.id))}`,
                    manga: {
                        id: entry.id,
                        mal_id: entry.id,
                        title: entry.title,
                        title_english: entry.title,
                        type: entry.type || 'Manga',
                        score: entry.score || 0,
                        images: { jpg: { image_url: entry.image, large_image_url: entry.image } },
                    },
                });
            }
        } else {
            const rawLn = localStorage.getItem('yorumi_ln_read_list_v1');
            const lnList = rawLn ? (JSON.parse(rawLn) as Array<{ id: string; title: string; image?: string; type?: string; score?: number }>) : [];
            if (Array.isArray(lnList)) {
                for (const entry of lnList) {
                    if (!entry?.title || scoreSearchRelevance(query, entry.title) <= 0) continue;
                    out.push({
                        id: entry.id,
                        title: entry.title,
                        subtitle: entry.type || 'Light Novel',
                        image: entry.image || '',
                        date: '',
                        type: entry.type || 'NOVEL',
                        duration: null,
                        score: entry.score,
                        url: `/ln/details/${encodeURIComponent(String(entry.id))}`,
                        ln: {
                            id: entry.id,
                            title: entry.title,
                            title_english: entry.title,
                            type: entry.type || 'Novel',
                            score: entry.score || 0,
                            images: { jpg: { image_url: entry.image || '', large_image_url: entry.image || '' } },
                        },
                    });
                }
            }
        }
    } catch {
        // Local storage access is best-effort
    }

    return rankAndDedupePreview(query, out).slice(0, limit);
};

const storePreviewCache = (key: string, items: SearchPreviewItem[]) => {
    if (items.length === 0) return;
    const ts = Date.now();
    previewCache.set(key, {
        data: items,
        expiresAt: ts + PREVIEW_CACHE_TTL_MS,
        staleUntil: ts + PREVIEW_STALE_TTL_MS,
    });
    if (previewCache.size > 160) {
        const oldest = previewCache.keys().next().value;
        if (oldest) previewCache.delete(oldest);
    }
};

const getPrefixCachedMatches = (
    group: SearchGroup,
    rawQuery: string,
    language: TitleLanguage,
    limit: number,
): SearchPreviewItem[] => {
    const query = rawQuery.trim();
    if (query.length < 2) return [];
    const vault = group === 'ln' ? 'false' : String(sessionStorage.getItem('_yrm_vlt_s') === 'unlocked');
    const prefix = `${group}:${vault}:${language}:`;
    const now = Date.now();
    const collected: SearchPreviewItem[] = [];

    for (const [key, entry] of previewCache.entries()) {
        if (!key.startsWith(prefix) || entry.staleUntil <= now) continue;
        for (const item of entry.data) {
            const source = item.raw ?? item.manga ?? item.ln;
            const alternatives = [source?.synonyms, source?.title_synonyms, source?.altNames].flatMap(
                (list) => (Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : [])
            );
            if (
                scoreSearchRelevance(
                    query,
                    item.title,
                    item.subtitle,
                    source?.title,
                    source?.title_english,
                    source?.title_romaji,
                    source?.title_native,
                    ...alternatives,
                ) > 0
            ) {
                collected.push(item);
            }
        }
    }

    return collected.length > 0 ? rankAndDedupePreview(query, collected).slice(0, limit) : [];
};

const mapAnimeListToPreview = (list: PreviewAnime[], language: TitleLanguage): SearchPreviewItem[] =>
    list.flatMap((item): SearchPreviewItem[] => {
        const routeId = getAnimeDetailsRouteId(item);
        if (!routeId) return [];
        return [{
            id: routeId,
            title: getDisplayTitle(item as unknown as Record<string, unknown>, language),
            subtitle: getSecondaryTitle(item as unknown as Record<string, unknown>, language),
            image: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || item.anilist_cover_image || '',
            date: item.aired?.string ? item.aired.string : item.year,
            type: item.type,
            duration: item.duration || null,
            score: item.score,
            status: item.status,
            nextAiringEpisode: item.nextAiringEpisode,
            latestEpisode: item.latestEpisode,
            episodes: item.episodes,
            raw: item,
            url: `/anime/details/${encodeURIComponent(routeId)}`,
        }];
    });

const mapMangaListToPreview = (list: PreviewManga[], language: TitleLanguage): SearchPreviewItem[] =>
    list.map((item) => ({
        id: item.id || item.mal_id,
        title: getDisplayTitle(item as unknown as Record<string, unknown>, language),
        subtitle: item.chapters ? `Chapters: ${item.chapters}` : getSecondaryTitle(item as unknown as Record<string, unknown>, language),
        image: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
        date: item.published?.string ? item.published.string : '',
        type: item.countryOfOrigin === 'KR'
            ? 'MANHWA'
            : item.countryOfOrigin === 'CN'
                ? 'MANHUA'
                : (item.type || 'MANGA'),
        duration: null,
        score: item.score,
        url: `/manga/details/${item.id || item.mal_id}`,
        manga: item,
    })) as SearchPreviewItem[];

const mapLNListToPreview = (list: LightNovel[], language: TitleLanguage): SearchPreviewItem[] =>
    list.map((item) => ({
        id: item.id,
        title: getDisplayTitle(item as unknown as Record<string, unknown>, language),
        subtitle: item.author || getSecondaryTitle(item as unknown as Record<string, unknown>, language),
        image: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
        date: item.countryOfOrigin === 'KR' ? 'Korean WN' : item.countryOfOrigin === 'CN' ? 'Chinese WN' : 'Japanese LN',
        type: item.countryOfOrigin === 'KR' ? 'KR (WN)' : item.countryOfOrigin === 'CN' ? 'CN (WN)' : (item.type || 'NOVEL'),
        duration: null,
        score: item.score,
        url: `/ln/details/${item.id}`,
        ln: item,
        manga: item,
    })) as SearchPreviewItem[];

const getCuratedLNMatches = (rawQuery: string, language: TitleLanguage, limit: number): SearchPreviewItem[] => {
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) return [];
    const lower = trimmed.toLowerCase();
    const matched = [...POPULAR_KOREAN_NOVELS, ...POPULAR_CHINESE_NOVELS].filter((item) =>
        matchesSearchTitle(trimmed, item.title, item.title_english, item.title_romaji, item.title_native, ...(item.synonyms || []))
        || Boolean(item.synopsis && item.synopsis.toLowerCase().includes(lower))
    );
    return mapLNListToPreview(matched, language).slice(0, limit);
};

const fetchTmdbAnimePreview = async (
    query: string,
    language: TitleLanguage,
    limit: number,
): Promise<SearchPreviewItem[]> => {
    const results = await withTimeout(tmdbService.searchMulti(query).catch(() => []), 2400, []);
    return results.filter(tmdbService.isAnimeContent).slice(0, limit).map((item) => {
        const isMovie = item.media_type === 'movie';
        const dateStr = item.release_date || item.first_air_date;
        const year = dateStr ? new Date(dateStr).getFullYear() : undefined;
        const displayTitle = language === 'eng'
            ? (item.name || item.title || item.original_name || item.original_title || '')
            : (item.original_name || item.original_title || item.name || item.title || '');
        const secondaryTitle = language === 'eng'
            ? (item.original_name || item.original_title || '')
            : (item.name || item.title || '');
        const anime: Partial<Anime> = {
            id: 0,
            mal_id: 0,
            tmdbId: item.id,
            source: 'tmdb',
            title: displayTitle,
            title_english: item.name || item.title || displayTitle,
            title_romaji: item.original_name || item.original_title || secondaryTitle,
            images: {
                jpg: {
                    image_url: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
                    large_image_url: item.poster_path ? `https://image.tmdb.org/t/p/w780${item.poster_path}` : '',
                },
            },
            score: item.vote_average ? Math.round(item.vote_average * 10) / 10 : 0,
            status: 'FINISHED',
            type: isMovie ? 'MOVIE' : 'TV',
            episodes: isMovie ? 1 : null,
            year,
        };

        return {
            id: item.id,
            title: displayTitle,
            subtitle: secondaryTitle,
            image: anime.images?.jpg.large_image_url || '',
            date: year,
            type: anime.type,
            duration: null,
            score: anime.score,
            url: `/anime/details/tmdb-${item.id}`,
            raw: anime,
        };
    }) as SearchPreviewItem[];
};

const withPreviewCache = async (
    key: string,
    loader: () => Promise<SearchPreviewItem[]>,
    forceRefresh = false,
): Promise<SearchPreviewItem[]> => {
    const now = Date.now();
    const cached = previewCache.get(key);
    if (!forceRefresh && cached && cached.expiresAt > now) {
        return cached.data;
    }
    const existing = inflightPreview.get(key);
    if (existing) return existing;

    const promise = loader()
        .then((items) => {
            storePreviewCache(key, items);
            return items;
        })
        .finally(() => {
            inflightPreview.delete(key);
        });

    inflightPreview.set(key, promise);
    return promise;
};

const withTimeout = <T,>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
    new Promise((resolve) => {
        const timer = window.setTimeout(() => resolve(fallback), ms);
        promise.then(
            (val) => {
                window.clearTimeout(timer);
                resolve(val);
            },
            () => {
                window.clearTimeout(timer);
                resolve(fallback);
            },
        );
    });

// A provider may index only the original title. Retry it if the expanded query missed.
async function previewByTitle(
    raw: string,
    search: (query: string) => Promise<SearchPreviewItem[]>,
) {
    const original = raw.trim();
    const query = resolveSearchAlias(original) ?? original;
    let results = await search(query);
    if (!results.length && query !== original) {
        results = await search(original);
    }
    return rankAndDedupePreview(original, results);
}

export const searchApi = {
    /**
     * Synchronously returns exact cache, prefix-cache, local library, or curated matches (<5ms)
     * so Search UI paints immediately on every keystroke without flashing blank skeletons.
     */
    getInstantPreview(
        group: SearchGroup,
        rawQuery: string,
        language: TitleLanguage,
        limit = 8,
    ): { items: SearchPreviewItem[]; isFresh: boolean } {
        const cacheKey = getPreviewCacheKey(group, rawQuery, language, limit);
        const now = Date.now();
        const cached = previewCache.get(cacheKey);
        if (cached && cached.staleUntil > now && cached.data.length > 0) {
            return { items: cached.data, isFresh: cached.expiresAt > now };
        }
        const local = getLocalLibraryMatches(group, rawQuery, limit);
        const prefixHits = getPrefixCachedMatches(group, rawQuery, language, limit);
        const curated = group === 'ln' ? getCuratedLNMatches(rawQuery, language, limit) : [];
        const combined = [...prefixHits, ...local, ...curated];
        return {
            items: combined.length > 0 ? rankAndDedupePreview(rawQuery, combined).slice(0, limit) : [],
            isFresh: false,
        };
    },

    /**
     * Unified SearchPage search: fires ONE single lean AniList GraphQL request for
     * Anime + Manga + Light Novels simultaneously (~350ms, 3x fewer rate-limit hits),
     * cancels stale queries via AbortSignal, and only invokes bounded fallbacks when needed.
     */
    async searchAllGroupsProgressive(
        rawQuery: string,
        language: TitleLanguage,
        options: {
            limit?: number;
            forceRefresh?: boolean;
            signal?: AbortSignal;
            instantByGroup?: Record<SearchGroup, { items: SearchPreviewItem[]; isFresh: boolean }>;
            onGroupUpdate: (group: SearchGroup, outcome: SearchGroupOutcome, done: boolean) => void;
        },
    ): Promise<void> {
        const limit = options.limit ?? 8;
        const trimmed = rawQuery.trim();
        const { signal, onGroupUpdate } = options;
        if (trimmed.length < 2 || signal?.aborted) return;

        const instant = options.instantByGroup ?? {
            anime: this.getInstantPreview('anime', trimmed, language, limit),
            manga: this.getInstantPreview('manga', trimmed, language, limit),
            ln: this.getInstantPreview('ln', trimmed, language, limit),
        };

        if (isBrowserOffline()) {
            (['anime', 'manga', 'ln'] as SearchGroup[]).forEach((group) => {
                onGroupUpdate(
                    group,
                    {
                        items: instant[group].items,
                        status: instant[group].items.length > 0 ? 'success' : 'offline',
                        fromCache: true,
                    },
                    true,
                );
            });
            return;
        }

        const isVault = !USES_LOCAL_SOURCES && sessionStorage.getItem('_yrm_vlt_s') === 'unlocked';
        if (isVault) {
            await Promise.all(
                (['anime', 'manga', 'ln'] as SearchGroup[]).map(async (group) => {
                    const out = await this.searchGroupProgressive(group, trimmed, language, {
                        limit,
                        forceRefresh: options.forceRefresh,
                        signal,
                        instant: instant[group],
                        onPartial: (items) => onGroupUpdate(group, { items, status: 'success' }, false),
                    });
                    if (!signal?.aborted) onGroupUpdate(group, out, true);
                }),
            );
            return;
        }

        const allFresh = !options.forceRefresh
            && instant.anime.isFresh
            && instant.manga.isFresh
            && instant.ln.isFresh;
        if (allFresh) {
            (['anime', 'manga', 'ln'] as SearchGroup[]).forEach((group) => {
                onGroupUpdate(group, { items: instant[group].items, status: 'success', fromCache: true }, true);
            });
            return;
        }

        const query = resolveSearchAlias(trimmed) ?? trimmed;
        let aniListFailed = false;
        let unified: { anime: Anime[]; manga: Manga[]; ln: LightNovel[] } = { anime: [], manga: [], ln: [] };

        try {
            unified = await searchUnifiedAniList(query, limit, signal);
            if (
                !signal?.aborted
                && query !== trimmed
                && unified.anime.length === 0
                && unified.manga.length === 0
                && unified.ln.length === 0
            ) {
                unified = await searchUnifiedAniList(trimmed, limit, signal);
            }
        } catch (err) {
            if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
            aniListFailed = true;
        }

        if (signal?.aborted) return;

        // 1. Immediately emit & cache Unified AniList results for all 3 groups!
        const animeItems = rankAndDedupePreview(
            trimmed,
            [...mapAnimeListToPreview(unified.anime as PreviewAnime[], language), ...instant.anime.items],
        ).slice(0, limit);
        const mangaItems = rankAndDedupePreview(
            trimmed,
            [...mapMangaListToPreview(unified.manga as PreviewManga[], language), ...instant.manga.items],
        ).slice(0, limit);
        const lnItems = rankAndDedupePreview(
            trimmed,
            [...mapLNListToPreview(unified.ln, language), ...instant.ln.items],
        ).slice(0, limit);

        if (animeItems.length > 0) {
            storePreviewCache(getPreviewCacheKey('anime', trimmed, language, limit), animeItems);
            onGroupUpdate('anime', { items: animeItems, status: 'success' }, true);
        } else if (!aniListFailed) {
            // Fast path: AniList succeeded with 0 anime; try quick single TMDB fallback before settling on empty
            onGroupUpdate('anime', { items: [], status: 'loading' }, false);
        }

        const mangaNeedsFallback = aniListFailed || mangaItems.length < 3;
        if (mangaItems.length > 0) {
            storePreviewCache(getPreviewCacheKey('manga', trimmed, language, limit), mangaItems);
            onGroupUpdate('manga', { items: mangaItems, status: 'success' }, !mangaNeedsFallback);
        }

        const lnNeedsFallback = aniListFailed || lnItems.length < 3;
        if (lnItems.length > 0) {
            storePreviewCache(getPreviewCacheKey('ln', trimmed, language, limit), lnItems);
            onGroupUpdate('ln', { items: lnItems, status: 'success' }, !lnNeedsFallback);
        }

        // 2. Run targeted fallbacks in parallel ONLY for groups that need them
        const fallbackTasks: Array<Promise<void>> = [];

        if (animeItems.length === 0) {
            fallbackTasks.push((async () => {
                const tmdbItems = await fetchTmdbAnimePreview(query, language, limit);
                if (signal?.aborted) return;
                const finalAnime = rankAndDedupePreview(trimmed, [...tmdbItems, ...instant.anime.items]).slice(0, limit);
                if (finalAnime.length > 0) {
                    storePreviewCache(getPreviewCacheKey('anime', trimmed, language, limit), finalAnime);
                    onGroupUpdate('anime', { items: finalAnime, status: 'success' }, true);
                } else {
                    onGroupUpdate(
                        'anime',
                        { items: [], status: aniListFailed ? 'error' : 'empty' },
                        true,
                    );
                }
            })());
        }

        if (mangaNeedsFallback) {
            fallbackTasks.push((async () => {
                let currentManga = [...mangaItems];
                const emitManga = (extra: Manga[], done: boolean) => {
                    if (signal?.aborted) return;
                    if (extra.length > 0) {
                        currentManga = rankAndDedupePreview(
                            trimmed,
                            [...currentManga, ...mapMangaListToPreview(extra as PreviewManga[], language)],
                        ).slice(0, limit);
                        storePreviewCache(getPreviewCacheKey('manga', trimmed, language, limit), currentManga);
                        onGroupUpdate('manga', { items: currentManga, status: 'success' }, done);
                    } else if (done) {
                        onGroupUpdate(
                            'manga',
                            {
                                items: currentManga,
                                status: currentManga.length > 0
                                    ? 'success'
                                    : (aniListFailed && !mdSucceeded ? 'error' : 'empty'),
                            },
                            true,
                        );
                    }
                };

                let mdSucceeded = false;
                const mdPromise = searchMangaDexFallback(query, limit, signal, 2400).then((items) => {
                    mdSucceeded = true;
                    if (items.length > 0) emitManga(items, false);
                    return items;
                }).catch(() => [] as Manga[]);

                const mkPromise = USES_LOCAL_SOURCES
                    ? withTimeout(
                        mangaService.searchMangaScraper(query, 1, limit, { fast: true }).then((r) => r.data || []).catch(() => [] as Manga[]),
                        2200,
                        [] as Manga[],
                    ).then((items) => {
                        if (items.length > 0) emitManga(items, false);
                        return items;
                    })
                    : Promise.resolve([] as Manga[]);

                await Promise.all([mdPromise, mkPromise]);
                emitManga([], true);
            })());
        }

        if (lnNeedsFallback) {
            fallbackTasks.push((async () => {
                const { lnService } = await import('../../services/lnService');
                const scraperExtra = await withTimeout(
                    lnService.searchNovels(query).catch(() => [] as LightNovel[]),
                    2400,
                    [] as LightNovel[],
                );
                if (signal?.aborted) return;
                const finalLN = rankAndDedupePreview(
                    trimmed,
                    [...lnItems, ...mapLNListToPreview(scraperExtra, language)],
                ).slice(0, limit);
                if (finalLN.length > 0) {
                    storePreviewCache(getPreviewCacheKey('ln', trimmed, language, limit), finalLN);
                    onGroupUpdate('ln', { items: finalLN, status: 'success' }, true);
                } else {
                    onGroupUpdate('ln', { items: [], status: aniListFailed ? 'error' : 'empty' }, true);
                }
            })());
        }

        if (fallbackTasks.length > 0) {
            await Promise.all(fallbackTasks);
        }
    },

    /**
     * Progressive search with SWR caching, offline detection, automatic fallback,
     * and structured error vs empty differentiation.
     */
    async searchGroupProgressive(
        group: SearchGroup,
        rawQuery: string,
        language: TitleLanguage,
        options: {
            limit?: number;
            forceRefresh?: boolean;
            signal?: AbortSignal;
            instant?: { items: SearchPreviewItem[]; isFresh: boolean };
            onPartial?: (items: SearchPreviewItem[]) => void;
        } = {},
    ): Promise<SearchGroupOutcome> {
        const limit = options.limit ?? 8;
        const trimmed = rawQuery.trim();
        if (trimmed.length < 2) {
            return { items: [], status: 'idle' };
        }

        const instant = options.instant ?? this.getInstantPreview(group, trimmed, language, limit);
        if (!options.instant && instant.items.length > 0) {
            options.onPartial?.(instant.items);
        }

        if (isBrowserOffline()) {
            return {
                items: instant.items,
                status: instant.items.length > 0 ? 'success' : 'offline',
                fromCache: true,
            };
        }

        if (!options.forceRefresh && instant.isFresh && instant.items.length > 0) {
            return { items: instant.items, status: 'success', fromCache: true };
        }

        try {
            const cacheKey = getPreviewCacheKey(group, trimmed, language, limit);
            const items = await withPreviewCache(
                cacheKey,
                () =>
                    previewByTitle(trimmed, (term) =>
                        group === 'anime'
                            ? this._fetchAnimePreview(term, language, limit, options.signal)
                            : group === 'manga'
                                ? this._fetchMangaPreview(term, language, limit, (partial) => {
                                    if (partial.length > 0) {
                                        options.onPartial?.(
                                            rankAndDedupePreview(trimmed, [...instant.items, ...partial]).slice(0, limit)
                                        );
                                    }
                                }, options.signal)
                                : this._fetchLNPreview(term, language, limit, options.signal)
                    ),
                Boolean(options.forceRefresh),
            );

            const merged = items.length > 0
                ? rankAndDedupePreview(trimmed, [...items, ...instant.items]).slice(0, limit)
                : instant.items;

            return {
                items: merged,
                status: merged.length > 0 ? 'success' : 'empty',
            };
        } catch (err) {
            if (options.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
                return { items: instant.items, status: instant.items.length > 0 ? 'success' : 'loading' };
            }
            if (isBrowserOffline()) {
                return {
                    items: instant.items,
                    status: instant.items.length > 0 ? 'success' : 'offline',
                    fromCache: instant.items.length > 0,
                };
            }
            return {
                items: instant.items,
                status: instant.items.length > 0 ? 'success' : 'error',
                error: err instanceof Error ? err.message : 'Provider temporarily unavailable',
                fromCache: instant.items.length > 0,
            };
        }
    },

    async getAnimePreview(rawQuery: string, language: TitleLanguage, limit = 8) {
        const cacheKey = getPreviewCacheKey('anime', rawQuery, language, limit);
        return withPreviewCache(cacheKey, () => previewByTitle(rawQuery, term => this._fetchAnimePreview(term, language, limit)));
    },

    async _fetchAnimePreview(rawQuery: string, language: TitleLanguage, limit = 8, signal?: AbortSignal) {
        const stripped = rawQuery.replace(/\s+movie$/i, '').trim() || rawQuery;
        const query = stripped;
        if (!USES_LOCAL_SOURCES && sessionStorage.getItem('_yrm_vlt_s') === 'unlocked') {
            try {
                const res = await fetch(`${API_BASE}/vault/anime/search?q=${encodeURIComponent(query)}`);
                const json = await res.json();
                if (json.success) {
                    return json.data.slice(0, limit).map((item: any) => {
                        const scraperId = String(item.scraperId || item.id || '').trim();
                        return {
                            id: scraperId,
                            title: item.title,
                            subtitle: item.releaseDate ? new Date(item.releaseDate).getFullYear().toString() : 'OVA',
                            image: item.image,
                            date: item.releaseDate,
                            type: item.type,
                            duration: null,
                            score: null,
                            raw: {
                                ...item,
                                id: 0,
                                mal_id: 0,
                                scraperId,
                                source: 'scraper',
                                images: { jpg: { image_url: item.image, large_image_url: item.image } },
                            },
                            url: `/anime/details/${encodeURIComponent(`s:${scraperId}`)}`,
                        };
                    });
                }
            } catch (e) {
                console.error('[Vault] Anime Search Error:', e);
            }
        }

        try {
            let list = (await searchAniListSingleGroup('anime', query, limit, signal)).anime || [];
            if (list.length === 0 && !signal?.aborted) {
                const typo = suggestSearchCorrection(rawQuery);
                if (typo && typo.correctedQuery.toLowerCase() !== query.toLowerCase()) {
                    list = (await searchAniListSingleGroup('anime', typo.correctedQuery, limit, signal)).anime || [];
                }
            }
            if (list.length > 0) {
                return mapAnimeListToPreview(list as PreviewAnime[], language);
            }
        } catch (err) {
            if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err;
            // Fall through to single bounded TMDB fallback below
        }

        if (signal?.aborted) return [];
        const tmdbPreview = await fetchTmdbAnimePreview(query, language, limit);
        if (tmdbPreview.length > 0) return tmdbPreview;

        // Final fallback via animeService backend route when running on web
        if (!USES_LOCAL_SOURCES) {
            const { data } = await animeService.searchAnime(query, 1, limit).catch(() => ({ data: [] as Anime[] }));
            if (data?.length) return mapAnimeListToPreview(data as PreviewAnime[], language);
        }
        return [];
    },

    async getMangaPreview(rawQuery: string, language: TitleLanguage, limit = 8) {
        const cacheKey = getPreviewCacheKey('manga', rawQuery, language, limit);
        return withPreviewCache(cacheKey, () => previewByTitle(rawQuery, term => this._fetchMangaPreview(term, language, limit)));
    },

    async _fetchMangaPreview(
        rawQuery: string,
        language: TitleLanguage,
        limit = 8,
        onPartial?: (items: SearchPreviewItem[]) => void,
        signal?: AbortSignal,
    ) {
        const query = rawQuery;
        const mapMangaItems = (list: PreviewManga[], maxCount?: number) =>
            mapMangaListToPreview(maxCount ? list.slice(0, maxCount) : list, language);

        if (!USES_LOCAL_SOURCES && sessionStorage.getItem('_yrm_vlt_s') === 'unlocked') {
            try {
                const res = await fetch(`${API_BASE}/vault/manga/search?q=${encodeURIComponent(query)}`);
                const json = await res.json();
                if (json.success) {
                    return json.data.slice(0, limit).map((item: any) => ({
                        id: item.id,
                        title: item.title,
                        subtitle: item.rating ? `★ ${item.rating}` : 'Manga',
                        image: item.image,
                        date: item.date,
                        type: item.type,
                        duration: null,
                        score: item.rating ? parseFloat(item.rating) : undefined,
                        url: `/manga/details/${encodeURIComponent(item.scraperId)}`,
                        manga: item,
                    }));
                }
            } catch (e) {
                console.error('[Vault] Manga Search Error:', e);
            }
        }

        let catalogFailed = false;
        const data: Manga[] = [];

        try {
            const fast = await searchAniListSingleGroup('manga', query, limit, signal);
            if (fast.manga?.length) {
                data.push(...fast.manga);
                onPartial?.(mapMangaItems(data as PreviewManga[], limit));
                // If AniList already returned rich matches, don't stall waiting for slow HTML scrapers
                if (data.length >= 3) {
                    return mapMangaItems(data as PreviewManga[]);
                }
            }
        } catch (err) {
            if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err;
            catalogFailed = true;
        }

        // Fast fallback: MangaDex (~250ms, real AniList IDs) + fast single-query MangaKatana in parallel
        let fallbackSucceeded = false;
        const mdPromise = searchMangaDexFallback(query, limit, signal, 2400)
            .then((items) => {
                fallbackSucceeded = true;
                if (items.length) {
                    data.push(...items);
                    onPartial?.(mapMangaItems(data as PreviewManga[], limit));
                }
                return items;
            })
            .catch(() => [] as Manga[]);

        const mkPromise = USES_LOCAL_SOURCES
            ? withTimeout(
                mangaService.searchMangaScraper(query, 1, limit, { fast: true }).catch(() => ({ data: [] as Manga[] })),
                2200,
                { data: [] as Manga[] },
            ).then((res) => {
                if (res.data?.length) {
                    fallbackSucceeded = true;
                    data.push(...res.data);
                    onPartial?.(mapMangaItems(data as PreviewManga[], limit));
                }
                return res;
            })
            : Promise.resolve({ data: [] as Manga[] });

        await Promise.all([mdPromise, mkPromise]);

        if (data.length === 0 && !signal?.aborted) {
            const typo = suggestSearchCorrection(rawQuery);
            if (typo && typo.correctedQuery.toLowerCase() !== query.toLowerCase()) {
                const retry = await searchAniListSingleGroup('manga', typo.correctedQuery, limit, signal)
                    .then((r) => r.manga || [])
                    .catch(() => [] as Manga[]);
                if (retry.length) data.push(...retry);
            }
        }

        if (data.length === 0 && catalogFailed && !fallbackSucceeded) {
            throw new Error('Manga provider temporarily unavailable');
        }

        return mapMangaItems(data as PreviewManga[]);
    },

    async getLNPreview(rawQuery: string, language: TitleLanguage, limit = 8) {
        const cacheKey = `ln:${language}:${limit}:${rawQuery.trim().toLowerCase()}`;
        return withPreviewCache(cacheKey, () => previewByTitle(rawQuery, term => this._fetchLNPreview(term, language, limit)));
    },

    async _fetchLNPreview(rawQuery: string, language: TitleLanguage, limit = 8, signal?: AbortSignal) {
        const query = rawQuery;
        const curated = getCuratedLNMatches(query, language, limit);
        try {
            const fast = await searchAniListSingleGroup('ln', query, limit, signal);
            const anilistItems = mapLNListToPreview(fast.ln || [], language);
            const merged = rankAndDedupePreview(rawQuery, [...curated, ...anilistItems]);
            if (merged.length >= 3) {
                return merged.slice(0, limit);
            }
        } catch (err) {
            if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err;
        }

        const { lnService } = await import('../../services/lnService');
        let items = await withTimeout(lnService.searchNovels(query).catch(() => []), 2500, []);
        if (items.length === 0 && !signal?.aborted) {
            const typo = suggestSearchCorrection(rawQuery);
            if (typo && typo.correctedQuery.toLowerCase() !== query.toLowerCase()) {
                items = await withTimeout(lnService.searchNovels(typo.correctedQuery).catch(() => []), 2500, []);
            }
        }
        return rankAndDedupePreview(rawQuery, [...curated, ...mapLNListToPreview(items, language)]).slice(0, limit);
    },
};
