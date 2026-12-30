import { preference, resolveReading } from './readingSources';
import { comizyDetails, dexDetails, nativeMangaPages, type MangaSourceDetails } from '../platform/sources/reading';
// API Service for Manga operations - Using AniList
import type { Manga, MangaChapter } from '../types/manga';
import { buildYorumiId } from '../utils/contentIdentity';
import axios from 'axios';
import { API_BASE, USES_LOCAL_SOURCES } from '../config/api';
import { getDisplayImageUrl } from '../utils/image';
import { mangaKatanaSource } from '../platform/sources/mangakatana';
import { isNativeMobile, isTauri } from '../platform/runtime';
import { createLocalMediaProxyUrl } from '../platform/localMediaProxy';
import { setLocalStorageWithCleanup } from '../utils/localStorageQuota';
import {
    getLocalAniListMangaDetails,
    getLocalAniListMangaPage,
    getLocalAniListTop100Manga,
    getLocalRandomMangaIds,
} from '../platform/sources/anilistManga';
const apiClient = axios.create({
    baseURL: API_BASE,
    timeout: 15000,
});
const responseCache = new Map<string, { data: any; timestamp: number }>();
const chapterListCache = new Map<string, { data: any; timestamp: number }>();
const chapterPagesCache = new Map<string, { data: any; timestamp: number }>();
const chapterListInFlight = new Map<string, Promise<any>>();
const chapterPagesInFlight = new Map<string, Promise<any>>();
const inFlightRequests = new Map<string, Promise<any>>();
const localSourceResolutionCache = new Map<string, Promise<HydratedManga>>();
type MangaHomeSections = {
    top: Manga[];
    popular: Manga[];
    manhwa: Manga[];
};
let mangaHomeSectionsPromise: Promise<MangaHomeSections> | null = null;
let activeLocalMangaResolutions = 0;
const pendingLocalMangaResolutions: Array<() => void> = [];
// Home-card enrichment is intentionally serialized so it cannot flood
// MangaKatana and starve an explicit details/chapter request from the user.
const MAX_LOCAL_MANGA_RESOLUTIONS = 1;

const scheduleLocalMangaResolution = async <T>(task: () => Promise<T>): Promise<T> => {
    if (activeLocalMangaResolutions >= MAX_LOCAL_MANGA_RESOLUTIONS) {
        await new Promise<void>((resolve) => pendingLocalMangaResolutions.push(resolve));
    }
    activeLocalMangaResolutions += 1;
    try {
        return await task();
    } finally {
        activeLocalMangaResolutions -= 1;
        pendingLocalMangaResolutions.shift()?.();
    }
};
const PERSISTED_CACHE_PREFIX = 'yorumi_manga_cache_v6';
const SEARCH_CACHE_TTL = 5 * 60 * 1000;
const DETAIL_CACHE_TTL = 15 * 60 * 1000;
const LIST_CACHE_TTL = 10 * 60 * 1000;
const SPOTLIGHT_CACHE_TTL = 10 * 60 * 1000;
const CHAPTER_LIST_CACHE_TTL = 20 * 60 * 1000;
const CHAPTER_PAGES_CACHE_TTL = 30 * 60 * 1000;

const isEmptyData = (data: any) => {
    if (!data) return true;
    if (Array.isArray(data) && data.length === 0) return true;
    if (Array.isArray(data.data) && data.data.length === 0) return true;
    return false;
};

const readPersistedCache = (key: string, ttl: number) => {
    try {
        const raw = localStorage.getItem(`${PERSISTED_CACHE_PREFIX}:${key}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { data: any; timestamp: number };
        if (!parsed || typeof parsed.timestamp !== 'number') return null;
        const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
        if (!isOffline && ttl !== Infinity && Date.now() - parsed.timestamp > ttl && !isEmptyData(parsed.data)) {
            return null;
        }
        return parsed.data;
    } catch {
        return null;
    }
};

const writePersistedCache = (key: string, data: any, timestamp: number) => {
    try {
        setLocalStorageWithCleanup(`${PERSISTED_CACHE_PREFIX}:${key}`, JSON.stringify({ data, timestamp }));
    } catch {
        // Ignore quota limits
    }
};

// Remove only genuinely legacy cache namespaces. Current v5 home caches must
// survive app restarts so Android can paint the Manga page immediately.
try {
    if (typeof window !== 'undefined' && window.localStorage) {
        Object.keys(localStorage).forEach(k => {
            const isLegacyVersion = /^yorumi_manga_cache_v[1-5]:/.test(k);
            const isUnversionedLegacy = /^(manga-unified|manga-spotlight|manga-top|manga-popular)(:|$)/.test(k);
            if (isLegacyVersion || isUnversionedLegacy) {
                localStorage.removeItem(k);
            }
        });
    }
} catch (e) {
    // Ignore
}

const getCached = (key: string, ttl: number) => {
    const memory = responseCache.get(key);
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (memory && !isEmptyData(memory.data) && (isOffline || ttl === Infinity || Date.now() - memory.timestamp < ttl)) {
        return memory.data;
    }

    const persisted = readPersistedCache(key, ttl);
    if (persisted && !isEmptyData(persisted)) {
        responseCache.set(key, { data: persisted, timestamp: Date.now() });
        return persisted;
    }

    return null;
};

const setCached = (key: string, data: any) => {
    if (isEmptyData(data)) return;
    const timestamp = Date.now();
    responseCache.set(key, { data, timestamp });
    writePersistedCache(key, data, timestamp);
};

const fetchWithCache = async <T>(cacheKey: string, ttl: number, fetcher: () => Promise<T>): Promise<T> => {
    const cached = getCached(cacheKey, ttl);
    if (cached && !isEmptyData(cached)) {
        return cached as T;
    }

    if (inFlightRequests.has(cacheKey)) {
        return inFlightRequests.get(cacheKey)! as Promise<T>;
    }

    const request = fetcher()
        .then((result) => {
            if (!isEmptyData(result)) {
                setCached(cacheKey, result);
            }
            return result;
        })
        .catch((err) => {
            const staleCache = getCached(cacheKey, Infinity);
            if (staleCache && !isEmptyData(staleCache)) {
                return staleCache as T;
            }
            throw err;
        })
        .finally(() => {
            inFlightRequests.delete(cacheKey);
        });

    inFlightRequests.set(cacheKey, request);
    return request;
};

interface AniListManga {
    id: number;
    title?: {
        english?: string;
        romaji?: string;
        native?: string;
    };
    coverImage?: {
        large?: string;
        extraLarge?: string;
    };
    description?: string;
    bannerImage?: string;
    format?: string;
    chapters?: number;
    volumes?: number;
    averageScore?: number;
    status?: string;
    genres?: string[];
    startDate?: { year?: number; month?: number; day?: number };
    endDate?: { year?: number; month?: number; day?: number };
    countryOfOrigin?: string;
    synonyms?: string[];
    characters?: any;
    relations?: any;
    staff?: any;
}

const mapAnilistToManga = (item: AniListManga) => ({
    mal_id: item.id, // Use AniList ID as primary for routing to match backend expectation
    id: item.id,
    yorumiId: buildYorumiId('manga', 'anilist', item.id),
    externalIds: { anilist: item.id },
    mappingStatus: 'unresolved' as const,
    title: item.title?.english || item.title?.romaji || item.title?.native || 'Unknown',
    title_english: item.title?.english,
    title_romaji: item.title?.romaji,
    title_native: item.title?.native,
    title_japanese: item.title?.native,
    images: {
        jpg: {
            image_url: item.coverImage?.large || '',
            large_image_url: item.coverImage?.extraLarge || item.coverImage?.large || ''
        }
    },
    synopsis: item.description?.replace(/<[^>]*>/g, '') || '',
    bannerImage: item.bannerImage,
    type: item.countryOfOrigin === 'KR' ? 'MANHWA' : item.countryOfOrigin === 'CN' ? 'MANHUA' : (item.format || 'MANGA'),
    chapters: item.chapters,
    volumes: item.volumes,
    score: item.averageScore ? item.averageScore / 10 : 0,
    status: item.status,
    genres: item.genres?.map((g: string) => ({ name: g, mal_id: 0 })) || [],
    authors: item.staff?.edges?.map((edge: any) => ({ name: edge.node?.name?.full || 'Unknown', role: edge.role || 'Story & Art', mal_id: 0 })) || [],
    published: {
        from: item.startDate ? `${item.startDate.year}-${item.startDate.month}-${item.startDate.day}` : undefined,
        to: item.endDate ? `${item.endDate.year}-${item.endDate.month}-${item.endDate.day}` : undefined,
        string: item.startDate?.year ? `${item.startDate.year}` : undefined
    },
    countryOfOrigin: item.countryOfOrigin,
    synonyms: item.synonyms || [],
    characters: item.characters,
    relations: item.relations
});

const mapAniListPage = (data: { media?: AniListManga[]; pageInfo?: { lastPage?: number; currentPage?: number; hasNextPage?: boolean } }) => ({
    data: data.media?.map(mapAnilistToManga) || [],
    pagination: {
        last_visible_page: data.pageInfo?.lastPage || 1,
        current_page: data.pageInfo?.currentPage || 1,
        has_next_page: data.pageInfo?.hasNextPage || false,
    },
});

const isMostlyLatin = (value: string | undefined) => {
    const normalized = String(value || '').replace(/[\s\d\p{P}]/gu, '');
    if (!normalized) return false;
    const latinChars = (normalized.match(/\p{Script=Latin}/gu) || []).length;
    return latinChars / normalized.length >= 0.6;
};

const pickScraperRomajiTitle = (scraperData: ScraperManga) =>
    scraperData.altNames?.find((name) => isMostlyLatin(name) && name.trim() !== scraperData.title)?.trim()
    || scraperData.title;

const pickScraperNativeTitle = (scraperData: ScraperManga) =>
    scraperData.altNames?.find((name) => name.trim() && !isMostlyLatin(name))?.trim()
    || scraperData.altNames?.find((name) => name.trim() !== scraperData.title)?.trim()
    || undefined;

const mapScraperToManga = (scraperData: ScraperManga) => {
    const image = getDisplayImageUrl(scraperData.coverImage || scraperData.thumbnail || '');
    return ({
    mal_id: scraperData.id,
    id: scraperData.id,
    scraper_id: scraperData.id,
    yorumiId: buildYorumiId('manga', 'mangakatana', scraperData.id),
    externalIds: { mangakatana: scraperData.id },
    mappingStatus: 'verified' as const,
    readingProvider: 'mangakatana',
    title: scraperData.title || 'Unknown',
    title_english: scraperData.title || 'Unknown',
    title_romaji: pickScraperRomajiTitle(scraperData),
    title_native: pickScraperNativeTitle(scraperData),
    title_japanese: pickScraperNativeTitle(scraperData),
    images: {
        jpg: {
            image_url: image,
            large_image_url: image
        }
    },
    synopsis: scraperData.synopsis || 'No synopsis available from source.',
    type: 'Manga',
    chapters: Array.isArray(scraperData.chapters) ? scraperData.chapters.length : 0,
    volumes: 0,
    score: 0,
    status: scraperData.status || 'Unknown',
    genres: scraperData.genres?.map((g: string) => ({ name: g, mal_id: 0 })) || [],
    authors: scraperData.author ? [{ name: scraperData.author, role: 'Story & Art', mal_id: 0 }] : [],
    published: { from: '', to: '', string: '' },
    countryOfOrigin: 'JP',
    synonyms: scraperData.altNames || []
    });
};

interface ScraperManga {
    id: string;
    title: string;
    thumbnail?: string;
    coverImage?: string;
    url: string;
    latestChapter?: string;
    status?: string;
    genres?: string[];
    author?: string;
    source?: string;
    altNames?: string[];
    synopsis?: string;
    chapters?: any[];
}

type HydratedManga = Manga & {
    resolvedChapters?: MangaChapter[];
};

const qualifyMangaChapters = (mangaId: string, chapters: MangaChapter[]): MangaChapter[] => chapters.map((chapter) => ({
    ...chapter,
    provider: chapter.provider || 'mangakatana',
    providerId: chapter.providerId || chapter.id,
    availability: chapter.availability || 'available',
    url: chapter.url,
    number: chapter.number ?? Number.parseFloat(chapter.title.match(/[\d.]+/)?.[0] || ''),
    language: chapter.language || 'en',
    id: chapter.id || `${mangaId}:${chapter.url}`,
}));

const getMangaTitleCandidates = (manga: Partial<Manga>) => {
    const raw = [
        manga.title_english,
        manga.title,
        manga.title_romaji,
        ...(Array.isArray(manga.synonyms) ? manga.synonyms : []),
        manga.title_native,
    ]
        .map((value) => String(value || '').trim())
        .filter(Boolean);
    const latin = raw.filter((value) => /[A-Za-z0-9]/.test(value));
    const nonLatin = raw.filter((value) => !/[A-Za-z0-9]/.test(value));
    return [...new Set([...latin, ...nonLatin])];
};

const normalizeComparableTitle = (value: string) => String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(the|a|an|manga|manhwa|manhua)\b/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const isConfirmedMangaSourceMatch = (manga: Partial<Manga>, sourceDetails: { title?: string; altNames?: string[] }) => {
    const expectedTitles = getMangaTitleCandidates(manga).map(normalizeComparableTitle).filter(Boolean);
    const sourceTitles = [
        sourceDetails.title,
        ...(Array.isArray(sourceDetails.altNames) ? sourceDetails.altNames : []),
    ].map((title) => normalizeComparableTitle(String(title || ''))).filter(Boolean);

    if (expectedTitles.length === 0 || sourceTitles.length === 0) return false;

    return expectedTitles.some((expected) => sourceTitles.some((actual) => {
        if (expected === actual) return true;
        if (actual.startsWith(`${expected} `) || expected.startsWith(`${actual} `)) return true;

        const expectedTokens = expected.split(' ').filter((token) => token.length > 1);
        const actualTokens = new Set(actual.split(' ').filter((token) => token.length > 1));
        if (expectedTokens.length < 2) return false;
        const matched = expectedTokens.filter((token) => actualTokens.has(token)).length;
        return matched / expectedTokens.length >= 0.82;
    }));
};

const isLikelyOneshotDetails = (details: { title?: string; chapters?: MangaChapter[] }) => {
    const chapters = details.chapters || [];
    if (chapters.length === 0) return true;
    if (chapters.length <= 2) {
        const allOneshotOrZero = chapters.every((ch) =>
            /\b(one[\s-]?shot|pilot|chapter\s*0\b|ch\.?\s*0\b)/i.test(ch.title || '')
        );
        if (allOneshotOrZero || /\b(one[\s-]?shot|pilot)\b/i.test(details.title || '')) {
            return true;
        }
    }
    return false;
};

const resolveLocalMangaKatanaDetails = async (manga: Partial<Manga>, triedNormalized = new Set<string>()) => {
    const candidates = getMangaTitleCandidates(manga).filter((title) => /[A-Za-z0-9]/.test(title));
    const expectsOneshot = /ONE[_\s-]?SHOT/i.test(String(manga.type || ''));
    let bestDetails: Awaited<ReturnType<typeof mangaKatanaSource.getDetails>> | null = null;
    let fallbackOneshot: Awaited<ReturnType<typeof mangaKatanaSource.getDetails>> | null = null;

    for (const title of candidates) {
        const normKey = normalizeComparableTitle(title);
        if (!normKey || triedNormalized.has(normKey)) continue;
        triedNormalized.add(normKey);
        try {
            const matches = await mangaKatanaSource.search(title);
            for (const match of matches.slice(0, 4)) {
                if (!match?.id) continue;
                const details = await mangaKatanaSource.getDetails(match.id);
                if (!isConfirmedMangaSourceMatch(manga, details)) continue;
                const count = Array.isArray(details.chapters) ? details.chapters.length : 0;
                if (count === 0) continue;

                if (!expectsOneshot && isLikelyOneshotDetails(details)) {
                    if (!fallbackOneshot) fallbackOneshot = details;
                    continue;
                }

                if (!bestDetails || count > (bestDetails.chapters?.length || 0)) {
                    bestDetails = details;
                }
                // Once we find a confirmed serialized entry with plenty of chapters, return immediately
                if (count >= 10) {
                    return bestDetails;
                }
            }
            if (bestDetails) return bestDetails;
        } catch (error) {
            console.warn('[MangaKatana] Source resolution failed for candidate:', title, error);
        }
    }
    return bestDetails || fallbackOneshot;
};

const enrichLocalManga = async (manga: Manga): Promise<HydratedManga> => {
    if (!USES_LOCAL_SOURCES || manga.scraper_id) return manga as HydratedManga;

    const key = String(manga.id || manga.mal_id || manga.title || '').trim();
    const existing = localSourceResolutionCache.get(key);
    if (existing) return existing;

    const request = scheduleLocalMangaResolution(() => resolveLocalMangaKatanaDetails(manga))
        .then((details) => {
            if (!details) {
                localSourceResolutionCache.delete(key);
                return manga as HydratedManga;
            }
            const chapters = qualifyMangaChapters(details.id, details.chapters || []);
            const enriched: HydratedManga = {
                ...manga,
                scraper_id: details.id,
                externalIds: { ...manga.externalIds, mangakatana: details.id },
                mappingStatus: 'verified',
                readingProvider: 'mangakatana',
                chapters: chapters.length || manga.chapters,
                resolvedChapters: chapters,
            };
            chapterListCache.set(details.id, {
                data: { chapters },
                timestamp: Date.now(),
            });
            return enriched;
        })
        .catch(() => manga as HydratedManga);

    localSourceResolutionCache.set(key, request);
    return request;
};

const unifiedKey = (id: string | number) =>
    `manga-unified:v8:${String(id)}:${isTauri() ? preference('manga', String(id)) : 'default'}`;

export const mangaService = {
    async getHomeSections(): Promise<MangaHomeSections> {
        if (mangaHomeSectionsPromise) return mangaHomeSectionsPromise;

        mangaHomeSectionsPromise = (async () => {
            if (USES_LOCAL_SOURCES) {
                const [top, popular, manhwa] = await Promise.all([
                    getLocalAniListMangaPage({ page: 1, sort: ['SCORE_DESC'] }),
                    getLocalAniListMangaPage({ page: 1, sort: ['POPULARITY_DESC'] }),
                    getLocalAniListMangaPage({ page: 1, sort: ['POPULARITY_DESC'], countryOfOrigin: 'KR' }),
                ]);
                return {
                    top: mapAniListPage(top).data,
                    popular: mapAniListPage(popular).data,
                    manhwa: mapAniListPage(manhwa).data,
                };
            }

            const response = await fetch(`${API_BASE}/anilist/manga/home-sections?page=1`);
            if (!response.ok) throw new Error(`Manga home sections failed (${response.status})`);
            const payload = await response.json();
            const sections = {
                top: (payload.top?.media || []).map(mapAnilistToManga),
                popular: (payload.popular?.media || []).map(mapAnilistToManga),
                manhwa: (payload.manhwa?.media || []).map(mapAnilistToManga),
            };
            setCached('manga-top:1', { data: sections.top, pagination: {} });
            setCached('manga-popular:1', { data: sections.popular, pagination: {} });
            setCached('manga-popular-manhwa:1', { data: sections.manhwa, pagination: {} });
            return sections;
        })().catch((error) => {
            mangaHomeSectionsPromise = null;
            throw error;
        });

        return mangaHomeSectionsPromise;
    },
    async enrichVisibleManga(items: Manga[], onItem?: (item: HydratedManga, index: number) => void) {
        if (!USES_LOCAL_SOURCES) return items;
        return Promise.all(items.map(async (item, index) => {
            const enriched = await enrichLocalManga(item);
            onItem?.(enriched, index);
            return enriched;
        }));
    },
    peekUnifiedMangaDetails(id: string | number) {
        return getCached(unifiedKey(id), DETAIL_CACHE_TTL) as Manga | null;
    },

    peekTopManga(page: number = 1) {
        return getCached(`manga-top:${page}`, LIST_CACHE_TTL) as { data: Manga[]; pagination: any } | null;
    },

    peekPopularManga(page: number = 1) {
        return getCached(`manga-popular:${page}`, LIST_CACHE_TTL) as { data: Manga[]; pagination: any } | null;
    },

    peekPopularManhwa(page: number = 1) {
        return getCached(`manga-popular-manhwa:${page}`, LIST_CACHE_TTL) as { data: Manga[]; pagination: any } | null;
    },

    peekOneShotManga(page: number = 1) {
        return getCached(`manga-one-shot:${page}`, LIST_CACHE_TTL) as { data: Manga[]; pagination: any } | null;
    },

    peekLatestMangaScraper(page: number = 1) {
        return getCached(`manga-latest:${page}`, LIST_CACHE_TTL) as { data: Manga[]; pagination: any } | null;
    },

    peekNewMangaScraper(page: number = 1) {
        return getCached(`manga-new:${page}`, LIST_CACHE_TTL) as { data: Manga[]; pagination: any } | null;
    },

    peekMangaDirectory(page: number = 1) {
        return getCached(`manga-directory:${page}`, LIST_CACHE_TTL) as { data: Manga[]; pagination: any } | null;
    },

    peekHotUpdates() {
        return getCached(`manga-hot-updates`, LIST_CACHE_TTL) as any[] | null;
    },

    peekEnrichedSpotlight() {
        return getCached(`manga-spotlight:v4`, SPOTLIGHT_CACHE_TTL) as { data: Manga[] } | null;
    },

    // Fetch top manga from AniList (sorted by SCORE)
    async getTopManga(page: number = 1) {
        return fetchWithCache(`manga-top:${page}`, LIST_CACHE_TTL, async () => {
            try {
                if (USES_LOCAL_SOURCES) {
                    return mapAniListPage(await getLocalAniListMangaPage({ page, sort: ['SCORE_DESC'] }));
                }
                const res = await fetch(`${API_BASE}/anilist/top/manga?page=${page}`);
                if (res.ok) {
                    const data = await res.json();
                    const items = data.media?.map(mapAnilistToManga) || [];
                    if (items.length > 0) {
                        return {
                            data: items,
                            pagination: {
                                last_visible_page: data.pageInfo?.lastPage || 1,
                                current_page: data.pageInfo?.currentPage || 1,
                                has_next_page: data.pageInfo?.hasNextPage || false
                            }
                        };
                    }
                }
            } catch (e) {
                console.warn('getTopManga failed, using directory fallback', e);
            }
            return mangaService.getMangaDirectory(page);
        });
    },

    peekTop100Manga(): Manga[] | null {
        const cached = getCached('manga-top-100-v2', LIST_CACHE_TTL);
        return Array.isArray(cached) && cached.length > 0 ? cached : null;
    },

    async getTop100Manga(): Promise<Manga[]> {
        return fetchWithCache('manga-top-100-v2', LIST_CACHE_TTL, async () => {
            const [homeSections, anilistTop100] = await Promise.all([
                USES_LOCAL_SOURCES
                    ? mangaService.getTopManga().then(({ data }) => ({ top: data })).catch(() => null)
                    : mangaService.getHomeSections().catch(() => null),
                getLocalAniListTop100Manga().then((items) => items.map(mapAnilistToManga)).catch(() => [] as Manga[]),
            ]);

            const combined: Manga[] = [
                ...(homeSections?.top || []),
                ...anilistTop100,
            ];

            if (combined.length < 100) {
                const pages = await Promise.all([1, 2, 3, 4, 5].map((p) =>
                    mangaService.getTopManga(p).catch(() => ({ data: [] as Manga[] }))
                ));
                for (const page of pages) {
                    combined.push(...(page?.data || []));
                }
            }

            const seen = new Set<string>();
            const deduped: Manga[] = [];
            for (const item of combined) {
                const key = String(item.id || item.mal_id || item.title || '').toLowerCase();
                if (!key || seen.has(key)) continue;
                seen.add(key);
                deduped.push(item);
                if (deduped.length >= 100) break;
            }
            return deduped;
        });
    },

    // Fetch trending manga from AniList (sorted by TRENDING)
    async getTrendingManga(page: number = 1) {
        try {
            if (USES_LOCAL_SOURCES) {
                return mapAniListPage(await getLocalAniListMangaPage({ page, perPage: 10, sort: ['TRENDING_DESC'] }));
            }
            const res = await fetch(`${API_BASE}/anilist/trending/manga?page=${page}`);
            if (res.ok) {
                const data = await res.json();
                const items = data.media?.map(mapAnilistToManga) || [];
                if (items.length > 0) {
                    return {
                        data: items,
                        pagination: {
                            last_visible_page: data.pageInfo?.lastPage || 1,
                            current_page: data.pageInfo?.currentPage || 1,
                            has_next_page: data.pageInfo?.hasNextPage || false
                        }
                    };
                }
            }
        } catch (e) {
            console.warn('getTrendingManga failed, using latest fallback', e);
        }
        return mangaService.getLatestMangaScraper(page);
    },

    // Fetch all-time popular manga from AniList (sorted by POPULARITY)
    async getPopularManga(page: number = 1) {
        return fetchWithCache(`manga-popular:${page}`, LIST_CACHE_TTL, async () => {
            try {
                if (USES_LOCAL_SOURCES) {
                    return mapAniListPage(await getLocalAniListMangaPage({ page, sort: ['POPULARITY_DESC'] }));
                }
                const res = await fetch(`${API_BASE}/anilist/popular/manga?page=${page}`);
                if (res.ok) {
                    const data = await res.json();
                    const items = data.media?.map(mapAnilistToManga) || [];
                    if (items.length > 0) {
                        return {
                            data: items,
                            pagination: {
                                last_visible_page: data.pageInfo?.lastPage || 1,
                                current_page: data.pageInfo?.currentPage || 1,
                                has_next_page: data.pageInfo?.hasNextPage || false
                            }
                        };
                    }
                }
            } catch (e) {
                console.warn('getPopularManga failed, using directory fallback', e);
            }
            return mangaService.getMangaDirectory(page);
        });
    },

    // Fetch popular manhwa from AniList
    async getPopularManhwa(page: number = 1) {
        return fetchWithCache(`manga-popular-manhwa:${page}`, LIST_CACHE_TTL, async () => {
            try {
                if (USES_LOCAL_SOURCES) {
                    return mapAniListPage(await getLocalAniListMangaPage({
                        page,
                        sort: ['POPULARITY_DESC'],
                        countryOfOrigin: 'KR',
                    }));
                }
                const res = await fetch(`${API_BASE}/anilist/top/manhwa?page=${page}`);
                if (res.ok) {
                    const data = await res.json();
                    const items = data.media?.map(mapAnilistToManga) || [];
                    if (items.length > 0) {
                        return {
                            data: items,
                            pagination: {
                                last_visible_page: data.pageInfo?.lastPage || 1,
                                current_page: data.pageInfo?.currentPage || 1,
                                has_next_page: data.pageInfo?.hasNextPage || false
                            }
                        };
                    }
                }
            } catch (e) {
                console.warn('getPopularManhwa failed, using new manga fallback', e);
            }
            return mangaService.getNewMangaScraper(page);
        });
    },

    // Search manga via AniList (cached + deduplicated)
    async searchManga(query: string, page: number = 1, limit: number = 18) {
        const normalized = query.trim().toLowerCase();
        const cacheKey = `manga-anilist-search:v2:${normalized}:${page}:${limit}`;
        const cached = getCached(cacheKey, 3 * 60 * 1000);
        if (cached) return cached;
        const existing = inFlightRequests.get(cacheKey);
        if (existing) return existing;

        const request = (async () => {
            const result = USES_LOCAL_SOURCES
                ? mapAniListPage(await getLocalAniListMangaPage({
                    page,
                    perPage: limit,
                    search: query,
                    sort: ['SEARCH_MATCH', 'POPULARITY_DESC'],
                }))
                : await fetch(`${API_BASE}/anilist/search/manga?q=${encodeURIComponent(query)}&page=${page}&limit=${limit}`)
                    .then(async (res) => {
                        if (!res.ok) throw new Error(`Manga search failed with status ${res.status}`);
                        const data = await res.json();
                        return {
                            data: data.media?.map(mapAnilistToManga) || [],
                            pagination: {
                                last_visible_page: data.pageInfo?.lastPage || 1,
                                current_page: data.pageInfo?.currentPage || 1,
                                has_next_page: data.pageInfo?.hasNextPage || false,
                            },
                        };
                    });
            if (result.data.length > 0) {
                setCached(cacheKey, result);
            }
            return result;
        })().finally(() => inFlightRequests.delete(cacheKey));

        inFlightRequests.set(cacheKey, request);
        return request;
    },

    // Get A-Z List for Manga via Backend (AniList)
    async getAZList(letter: string, page: number = 1) {
        if (USES_LOCAL_SOURCES) {
            const data = await getLocalAniListMangaPage({
                page,
                perPage: 18,
                search: letter,
                sort: ['SEARCH_MATCH', 'POPULARITY_DESC'],
            });
            const expected = letter.trim().toLowerCase();
            return mapAniListPage({
                ...data,
                media: data.media.filter((item) => {
                    const title = item.title?.english || item.title?.romaji || item.title?.native || '';
                    return expected === '#' ? /^\W|^\d/.test(title) : title.toLowerCase().startsWith(expected);
                }),
            });
        }
        const res = await fetch(`${API_BASE}/anilist/manga/az-list/${encodeURIComponent(letter)}?page=${page}`);
        const data = await res.json();
        return {
            data: data.media?.map(mapAnilistToManga) || [],
            pagination: {
                last_visible_page: data.pageInfo?.lastPage || 1,
                current_page: data.pageInfo?.currentPage || 1,
                has_next_page: data.pageInfo?.hasNextPage || false
            }
        };
    },

    async getOneShotManga(page: number = 1) {
        return fetchWithCache(`manga-one-shot:${page}`, LIST_CACHE_TTL, async () => {
            if (USES_LOCAL_SOURCES) {
                return mapAniListPage(await getLocalAniListMangaPage({
                    page,
                    sort: ['POPULARITY_DESC'],
                    format: 'ONE_SHOT',
                }));
            }
            const res = await fetch(`${API_BASE}/anilist/top/one-shot?page=${page}`);
            const data = await res.json();
            return {
                data: data.media?.map(mapAnilistToManga) || [],
                pagination: {
                    last_visible_page: data.pageInfo?.lastPage || 1,
                    current_page: data.pageInfo?.currentPage || 1,
                    has_next_page: data.pageInfo?.hasNextPage || false
                }
            };
        });
    },

    // Get manga details by ID
    async getMangaDetails(id: number | string) {
        const cacheKey = `manga-details:${String(id)}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey)!;
        }

        try {
            const request = (USES_LOCAL_SOURCES
                ? getLocalAniListMangaDetails(Number(id))
                : fetch(`${API_BASE}/anilist/manga/${id}`).then(async (res) => {
                    if (!res.ok) throw new Error('Failed to fetch details');
                    return res.json();
                })
            )
                .then((data) => {
                    const result = { data: mapAnilistToManga(data) };
                    if (result.data) {
                        setCached(cacheKey, result);
                    }
                    return result;
                })
                .finally(() => {
                    inFlightRequests.delete(cacheKey);
                });

            inFlightRequests.set(cacheKey, request);
            return await request;
        } catch (e) {
            console.error('getMangaDetails failed:', e);
            return { data: null };
        }
    },

    // Get manga chapters from MangaKatana scraper
    async getChapters(mangaId: string) {
        const now = Date.now();
        const cached = chapterListCache.get(mangaId);
        if (cached && now - cached.timestamp < CHAPTER_LIST_CACHE_TTL) {
            return cached.data;
        }

        if (chapterListInFlight.has(mangaId)) {
            return chapterListInFlight.get(mangaId)!;
        }

        const request = (USES_LOCAL_SOURCES
            ? mangaKatanaSource.getChapters(mangaId).then((chapters) => ({ chapters: qualifyMangaChapters(mangaId, chapters) }))
            : apiClient.get(`/manga/chapters/${encodeURIComponent(mangaId)}`).then(({ data }) => data)
        )
            .then((data) => {
                if (data?.chapters && Array.isArray(data.chapters)) {
                    data.chapters = qualifyMangaChapters(mangaId, data.chapters);
                    if (data.chapters.length > 0) chapterListCache.set(mangaId, { data, timestamp: Date.now() });
                }
                return data;
            })
            .finally(() => {
                chapterListInFlight.delete(mangaId);
            });

        chapterListInFlight.set(mangaId, request);
        return request;
    },

    // Get chapter pages from MangaKatana scraper
    async getChapterPages(chapterUrl: string) {
        const now = Date.now();
        const cached = chapterPagesCache.get(chapterUrl);
        if (cached && now - cached.timestamp < CHAPTER_PAGES_CACHE_TTL) {
            return cached.data;
        }

        if (chapterPagesInFlight.has(chapterUrl)) {
            return chapterPagesInFlight.get(chapterUrl)!;
        }

        const fetchOnce = async () => {
            let resultData;
            if (isTauri() && /^https:\/\/(?:comizy\.io|mangadex\.org)\//i.test(chapterUrl)) {
                const pages = await nativeMangaPages(chapterUrl);
                resultData = { pages: await Promise.all(pages.map(async page => ({
                    ...page, imageUrl: await createLocalMediaProxyUrl(page.imageUrl, chapterUrl),
                }))) };
            } else if (USES_LOCAL_SOURCES && chapterUrl.includes('mangakatana.com')) {
                const pages = await mangaKatanaSource.getContent(chapterUrl);
                resultData = { pages: (isTauri() || isNativeMobile()) ? await Promise.all(pages.map(async (page) => ({
                    ...page, imageUrl: await createLocalMediaProxyUrl(page.imageUrl, chapterUrl),
                }))) : pages };
            } else if (chapterUrl.includes('toonily.com') || chapterUrl.includes('manhwaread.com')) {
                const res = await fetch(`${API_BASE}/vault/manga/pages?url=${encodeURIComponent(chapterUrl)}`);
                const vaultData = await res.json();
                
                // Proxy Toonily images to avoid 403 Forbidden hotlink blocks
                if (vaultData?.pages && Array.isArray(vaultData.pages)) {
                    vaultData.pages = vaultData.pages.map((p: any) => ({
                        ...p,
                        imageUrl: `${API_BASE}/image/proxy?url=${encodeURIComponent(p.imageUrl)}`
                    }));
                }
                resultData = vaultData;
            } else {
                const { data } = await apiClient.get('/manga/pages', {
                    params: { url: chapterUrl },
                });
                resultData = data;
            }
            
            if (resultData?.pages && Array.isArray(resultData.pages) && resultData.pages.length > 0) {
                chapterPagesCache.set(chapterUrl, { data: resultData, timestamp: Date.now() });
            }
            return resultData;
        };

        const request = (async () => {
            try {
                return await fetchOnce();
            } catch {
                // Retry once to handle transient scraper/network failures.
                return fetchOnce();
            } finally {
                chapterPagesInFlight.delete(chapterUrl);
            }
        })();

        chapterPagesInFlight.set(chapterUrl, request);
        return request;
    },

    // Search manga on MangaKatana scraper with local pagination
    async searchMangaScraper(query: string, page: number = 1, limit: number = 18, options?: { fast?: boolean }) {
        const normalizedQuery = query.trim().toLowerCase();
        const cacheKey = `manga-search:v2:${normalizedQuery}`;

        let items = getCached(cacheKey, SEARCH_CACHE_TTL) as ScraperManga[] | null;
        if (!items) {
            if (inFlightRequests.has(cacheKey)) {
                items = await inFlightRequests.get(cacheKey)!;
            } else {
                const request = (USES_LOCAL_SOURCES
                    ? mangaKatanaSource.search(query, options?.fast ? { maxQueries: 1 } : undefined).then((results) => results as ScraperManga[])
                    : fetch(`${API_BASE}/manga/search?q=${encodeURIComponent(query)}`)
                        .then(async (res) => {
                            const data = await res.json();
                            return Array.isArray(data) ? data : (data?.data || []);
                        })
                )
                    .finally(() => {
                        inFlightRequests.delete(cacheKey);
                });
                inFlightRequests.set(cacheKey, request);
                items = await request;
                if (Array.isArray(items) && items.length > 0) {
                    setCached(cacheKey, items);
                }
            }
        }

        const safeLimit = Math.max(1, limit);
        const resolvedItems = items || [];
        const total = resolvedItems.length;
        const lastPage = Math.max(1, Math.ceil(total / safeLimit));
        const currentPage = Math.min(Math.max(page, 1), lastPage);
        const start = (currentPage - 1) * safeLimit;
        
        const pageItems = resolvedItems.slice(start, start + safeLimit).map((item: ScraperManga) => {
            const image = getDisplayImageUrl(item.thumbnail || item.coverImage || '');
            return {
                mal_id: item.id,
                id: item.id,
                scraper_id: item.id,
                title: item.title || 'Unknown',
                title_english: item.title,
                title_romaji: item.title,
                images: {
                    jpg: {
                        image_url: image,
                        large_image_url: image
                    }
                },
                synopsis: '',
                type: 'Manga',
                chapters: 0,
                volumes: 0,
                score: 0,
                status: 'Unknown',
                genres: [],
                authors: [],
                published: { string: '' },
                countryOfOrigin: 'JP',
                latestChapter: item.latestChapter,
                source: item.source || 'mangakatana'
            };
        });

        return {
            data: pageItems,
            pagination: {
                last_visible_page: lastPage,
                current_page: currentPage,
                has_next_page: currentPage < lastPage
            }
        };
    },

    async getLatestMangaScraper(page: number = 1) {
        return fetchWithCache(`manga-latest:${page}`, LIST_CACHE_TTL, async () => {
            const data = USES_LOCAL_SOURCES
                ? await mangaKatanaSource.getList('/latest', page).then(({ results, totalPages }) => ({
                    data: results,
                    pagination: { total_pages: totalPages },
                }))
                : await fetch(`${API_BASE}/manga/latest?page=${page}`).then((res) => res.json());
            const items = data.data || [];
            const totalPages = data.pagination?.total_pages || (page + (items.length === 20 ? 1 : 0));
            return {
                data: items.map((item: ScraperManga) => ({ ...mapScraperToManga(item), latestChapter: item.latestChapter, id: item.id })),
                pagination: {
                    last_visible_page: totalPages,
                    current_page: page,
                    has_next_page: page < totalPages
                }
            };
        });
    },

    async getNewMangaScraper(page: number = 1) {
        return fetchWithCache(`manga-new:${page}`, LIST_CACHE_TTL, async () => {
            const data = USES_LOCAL_SOURCES
                ? await mangaKatanaSource.getList('/new-manga', page).then(({ results, totalPages }) => ({
                    data: results,
                    pagination: { total_pages: totalPages },
                }))
                : await fetch(`${API_BASE}/manga/new-manga?page=${page}`).then((res) => res.json());
            const items = data.data || [];
            const totalPages = data.pagination?.total_pages || (page + (items.length === 20 ? 1 : 0));
            return {
                data: items.map((item: ScraperManga) => ({ ...mapScraperToManga(item), latestChapter: item.latestChapter, id: item.id })),
                pagination: {
                    last_visible_page: totalPages,
                    current_page: page,
                    has_next_page: page < totalPages
                }
            };
        });
    },

    async getMangaDirectory(page: number = 1) {
        return fetchWithCache(`manga-directory:${page}`, LIST_CACHE_TTL, async () => {
            const data = USES_LOCAL_SOURCES
                ? await mangaKatanaSource.getList('/manga', page).then(({ results, totalPages }) => ({
                    data: results,
                    pagination: { total_pages: totalPages },
                }))
                : await fetch(`${API_BASE}/manga/directory?page=${page}`).then((res) => res.json());
            const items = data.data || [];
            const totalPages = data.pagination?.total_pages || (page + (items.length === 20 ? 1 : 0));
            return {
                data: items.map((item: ScraperManga) => ({ ...mapScraperToManga(item), latestChapter: item.latestChapter, id: item.id })),
                pagination: {
                    last_visible_page: totalPages,
                    current_page: page,
                    has_next_page: page < totalPages
                }
            };
        });
    },

    async getHotUpdates() {
        return fetchWithCache(`manga-hot-updates`, LIST_CACHE_TTL, async () => {
            if (USES_LOCAL_SOURCES) {
                return mangaKatanaSource.getHotUpdates();
            }
            const response = await fetch(`${API_BASE}/manga/hot-updates`);
            if (!response.ok) throw new Error('Failed to fetch hot updates');
            const data = await response.json();
            return data.data;
        });
    },

    async prefetchChapters(urls: string[]) {
        if (USES_LOCAL_SOURCES) return;
        try {
            await apiClient.post('/manga/prefetch', { urls });
        } catch (err) {
            console.error('Prefetch failed', err);
        }
    },

    async getEnrichedSpotlight() {
        return fetchWithCache(`manga-spotlight:v4`, SPOTLIGHT_CACHE_TTL, async () => {
            if (USES_LOCAL_SOURCES) {
                // Match Electron exactly: the spotlight is selected from the
                // first eight MangaKatana hot updates, never from AniList.
                const hotUpdates = await mangaService.getHotUpdates();
                const visible = hotUpdates.slice(0, 8).flatMap((item: any) => {
                    const id = String(item.id || '').replace(/^mk:/i, '').trim();
                    const title = String(item.title || '').trim();
                    const image = getDisplayImageUrl(item.thumbnail || item.coverImage || '');
                    if (!id || !title || !image) return [];
                    const chapterMatch = String(item.chapter || item.latestChapter || '').match(/[\d.]+/);
                    const chapterCount = chapterMatch ? Number.parseFloat(chapterMatch[0]) : undefined;
                    return [{
                        mal_id: id,
                        id,
                        scraper_id: id,
                        title,
                        title_english: title,
                        title_romaji: title,
                        images: { jpg: { large_image_url: image, image_url: image } },
                        chapters: chapterCount,
                        type: 'Manga',
                        status: 'Publishing',
                        score: 0,
                        genres: [],
                        synopsis: item.chapter ? `Latest chapter: ${item.chapter}. (Source: MangaKatana)` : 'Featured on MangaKatana.',
                    } as Manga];
                });
                return { data: visible };
            }
            try {
                const res = await fetch(`${API_BASE}/manga/spotlight`);
                if (res.ok) {
                    const data = await res.json();
                    const items = data.data?.map(mapAnilistToManga) || [];
                    if (items.length > 0) {
                        return { data: items };
                    }
                }
            } catch (e) {
                console.warn('getEnrichedSpotlight failed, using hot updates fallback', e);
            }
            const hot = await mangaService.getHotUpdates().catch(() => []);
            if (Array.isArray(hot) && hot.length > 0) {
                const mappedHot = hot.slice(0, 8).map((item: any) => ({
                    mal_id: item.id,
                    id: item.id,
                    title: item.title,
                    title_english: item.title,
                    images: { jpg: { large_image_url: item.thumbnail, image_url: item.thumbnail } },
                    chapters: item.chapter ? parseInt(item.chapter.replace(/\D/g, '')) || undefined : undefined,
                    type: 'Manga',
                    status: 'Unknown',
                    score: 0,
                    genres: [],
                    synopsis: `Latest Chapter: ${item.chapter}`
                } as unknown as Manga));
                return { data: mappedHot };
            }
            return { data: [] };
        });
    },

    // Get scraper details (fallback for string IDs)
    // Get scraper details (fallback for string IDs)
    async getScraperMangaDetails(id: string) {
        const cacheKey = `manga-scraper-details:v4:${id}`;
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey)!;
        }

        try {
            const request = (USES_LOCAL_SOURCES
                ? mangaKatanaSource.getDetails(id).then((details) => ({ data: details }))
                : fetch(`${API_BASE}/manga/details/${encodeURIComponent(id)}`).then(async (res) => {
                    if (!res.ok) return { data: null };
                    return res.json();
                })
            )
                .then((json) => {
                    const scraperData = json.data as ScraperManga | null;

                    if (!scraperData?.id || !String(scraperData.title || '').trim()) return null;

                    const mapped = mapScraperToManga(scraperData) as HydratedManga;
                    if (Array.isArray(scraperData.chapters) && scraperData.chapters.length > 0) {
                        mapped.resolvedChapters = scraperData.chapters as MangaChapter[];
                        chapterListCache.set(String(id), {
                            data: { chapters: scraperData.chapters },
                            timestamp: Date.now(),
                        });
                    }
                    if (mapped) {
                        setCached(cacheKey, mapped);
                    }
                    return mapped;
                })
                .finally(() => {
                    inFlightRequests.delete(cacheKey);
                });

            inFlightRequests.set(cacheKey, request);
            return await request;
        } catch (error) {
            console.error('getScraperMangaDetails failed:', error);
            return null;
        }
    },

    // Unified details endpoint (supports AniList numeric IDs and scraper IDs)
    async getUnifiedMangaDetails(id: string | number, seedManga?: Partial<Manga> | null) {
        const cacheKey = unifiedKey(id);
        const cached = getCached(cacheKey, DETAIL_CACHE_TTL);
        if (cached) return cached;
        if (inFlightRequests.has(cacheKey)) {
            return inFlightRequests.get(cacheKey)!;
        }

        if (USES_LOCAL_SOURCES) {
            const numeric = /^\d+$/.test(String(id));
            if (!numeric && (!isTauri() || String(id).startsWith('vault'))) {
                return mangaService.getScraperMangaDetails(String(id));
            }
            if (isTauri()) {
                const key = String(id);
                const choice = preference('manga', key);
                const request = (async () => {
                    const direct = numeric ? null : mangaService.getScraperMangaDetails(key);
                    const meta = numeric ? mangaService.getMangaDetails(id).then(r => r.data).catch(() => null) : direct;
                    let enriched: Manga | null = null;
                    void meta?.then(data => { enriched = data; });
                    const seed = seedManga?.title ? seedManga : await meta;
                    if (!seed) return null;
                    const names = getMangaTitleCandidates(seed);
                    const source = await resolveReading<MangaSourceDetails>('manga', key, choice, async provider => {
                        if (provider === 'comizy') return comizyDetails(names);
                        if (provider === 'dex') return dexDetails(names, numeric ? key : '');
                        if (direct) {
                            const data = await direct;
                            return data && { id: key, title: data.title, chapters: qualifyMangaChapters(key, data.resolvedChapters || []) };
                        }
                        const exact = await resolveLocalMangaKatanaDetails(seed);
                        if (exact) return exact;
                        const full = await meta;
                        return full && full !== seed ? resolveLocalMangaKatanaDetails(full, new Set(names.map(normalizeComparableTitle))) : null;
                    });
                    const base = enriched || (seedManga?.title && source ? seed : (await meta) || seed);
                    const mapped = { ...base } as HydratedManga;
                    if (!source) {
                        mapped.resolvedChapters = [];
                        mapped.scraper_id = undefined;
                        mapped.readingProvider = undefined;
                        return mapped;
                    }
                    const chapters = qualifyMangaChapters(source.id, source.chapters);
                    const provider = chapters[0].provider || 'mangakatana';
                    // Keep catalog and library identity stable when switching editions.
                    mapped.scraper_id = provider === 'mangakatana' ? source.id : undefined;
                    mapped.readingProvider = provider;
                    mapped.resolvedChapters = chapters;
                    mapped.chapters = chapters.length;
                    mapped.mappingStatus = 'verified';
                    chapterListCache.set(source.id, { data: { chapters }, timestamp: Date.now() });
                    setCached(cacheKey, mapped);
                    if (seedManga?.title) void meta?.then(full => {
                        if (!full) return;
                        const hydrated = { ...full, ...mapped, synopsis: full.synopsis || mapped.synopsis,
                            genres: full.genres?.length ? full.genres : mapped.genres,
                            authors: full.authors?.length ? full.authors : mapped.authors };
                        setCached(cacheKey, hydrated);
                    });
                    return mapped;
                })().finally(() => inFlightRequests.delete(cacheKey));
                inFlightRequests.set(cacheKey, request);
                return request;
            }
            const request = (async () => {
                const triedNormalized = new Set<string>();
                const seedHasTitles = Boolean(seedManga && (seedManga.title || seedManga.title_english || seedManga.title_romaji));
                const [localDetails, initialSourceDetails] = await Promise.all([
                    mangaService.getMangaDetails(id).catch(() => ({ data: null })),
                    seedHasTitles ? resolveLocalMangaKatanaDetails(seedManga!, triedNormalized) : Promise.resolve(null),
                ]);
                const base = localDetails.data || seedManga;
                const mapped = base ? { ...base } as HydratedManga : null;
                if (!mapped) return mapped;

                const sourceDetails = initialSourceDetails || await resolveLocalMangaKatanaDetails(mapped, triedNormalized);
                if (sourceDetails) {
                    const sourceChapters = qualifyMangaChapters(sourceDetails.id, sourceDetails.chapters || []);
                    mapped.scraper_id = sourceDetails.id;
                    mapped.externalIds = { ...mapped.externalIds, mangakatana: sourceDetails.id };
                    mapped.mappingStatus = 'verified';
                    mapped.readingProvider = 'mangakatana';
                    mapped.resolvedChapters = sourceChapters;
                    mapped.chapters = sourceChapters.length || mapped.chapters;
                    mapped.title_english = mapped.title_english || sourceDetails.title;
                    mapped.synonyms = [...new Set([...(mapped.synonyms || []), ...(sourceDetails.altNames || [])])];
                    const chapterPayload = { chapters: sourceChapters };
                    [
                        String(id),
                        String(mapped.id || ''),
                        String(mapped.mal_id || ''),
                        String(sourceDetails.id || ''),
                    ]
                        .map((key) => key.trim())
                        .filter(Boolean)
                        .forEach((key) => {
                            chapterListCache.set(key, { data: chapterPayload, timestamp: Date.now() });
                        });
                }

                if (mapped.resolvedChapters?.length) {
                    setCached(cacheKey, mapped);
                }
                return mapped;
            })().finally(() => {
                inFlightRequests.delete(cacheKey);
            });

            inFlightRequests.set(cacheKey, request);
            return request;
        }

        const request = fetch(`${API_BASE}/manga/details/${encodeURIComponent(String(id))}?includeChapters=1&v=4`, { cache: 'no-store' })
            .then(async (res) => {
                if (!res.ok) throw new Error(`Failed to fetch unified manga details (${res.status})`);
                const json = await res.json();
                const data = json.data;
                if (!data) return null;

                let mapped: HydratedManga | null = null;

                if (data.title && typeof data.title === 'object') {
                    mapped = mapAnilistToManga(data) as HydratedManga;
                    if (typeof data.scraperId === 'string' && data.scraperId.trim()) {
                        mapped.scraper_id = data.scraperId.trim();
                    }
                } else if (typeof data.title === 'string') {
                    mapped = mapScraperToManga(data) as HydratedManga;
                }

                if (mapped && typeof json.scraperId === 'string' && json.scraperId.trim()) {
                    mapped.scraper_id = mapped.scraper_id || json.scraperId.trim();
                }

                if (mapped && Array.isArray(json.chapters) && json.chapters.length > 0) {
                    mapped.resolvedChapters = json.chapters;
                    const chapterPayload = { chapters: json.chapters };
                    [
                        String(id),
                        String(mapped.scraper_id || ''),
                        String(mapped.id || ''),
                        String(mapped.mal_id || ''),
                    ]
                        .map((key) => key.trim())
                        .filter(Boolean)
                        .forEach((key) => {
                            chapterListCache.set(key, { data: chapterPayload, timestamp: Date.now() });
                        });
                }

                if (mapped?.resolvedChapters?.length) {
                    setCached(cacheKey, mapped);
                }
                return mapped;
            })
            .finally(() => {
                inFlightRequests.delete(cacheKey);
            });

        inFlightRequests.set(cacheKey, request);
        return request;
    },

    // Get random manga (Client-side pool for speed)
    async getRandomManga() {
        // If queue is empty or running low, trigger a refill if not already happening
        if (randomMangaQueue.length === 0) {
            if (!refillPromise) {
                refillPromise = (async () => {
                    try {
                        const batch = USES_LOCAL_SOURCES
                            ? await getLocalRandomMangaIds()
                            : await fetch(`${API_BASE}/anilist/random-manga`).then(async (res) => {
                                if (!res.ok) throw new Error('Failed to fetch random manga batch');
                                return res.json() as Promise<Array<{ id: number }>>;
                            });

                        // Shuffle the batch
                        for (let i = batch.length - 1; i > 0; i--) {
                            const j = Math.floor(Math.random() * (i + 1));
                            [batch[i], batch[j]] = [batch[j], batch[i]];
                        }

                        randomMangaQueue.push(...batch);
                    } catch (error) {
                        console.error('Error replenishing random manga queue:', error);
                        // Fallback if fetch fails
                        randomMangaQueue.push({ id: Math.floor(Math.random() * 50000) + 1 });
                    } finally {
                        refillPromise = null;
                    }
                })();
            }

            // Wait for the refill to complete
            await refillPromise;
        }

        return randomMangaQueue.pop() || { id: 1 };
    }
};

// Queue to store random manga IDs locally
const randomMangaQueue: { id: number }[] = [];
// Singleton promise to prevent parallel refill requests (race condition fix)
let refillPromise: Promise<void> | null = null;
