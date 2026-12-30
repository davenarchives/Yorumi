import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { episodeMetadataService, type AnimeMetadataPayload } from '../services/episodeMetadataService';
import { cacheImage } from '../services/offlineImageCache';
import { storage, type WatchProgress } from '../utils/storage';
import { useActivityHistory } from './useActivityHistory';
import type { Anime, Episode } from '../types/anime';

interface PlaybackProgress {
    positionSeconds?: number;
    durationSeconds?: number;
}

let watchHistoryCache: { rawKey: string; items: WatchProgress[] } | null = null;
const getRawWatchHistoryKey = () => {
    try {
        const vault = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('_yrm_vlt_s') === 'unlocked';
        const storageKey = vault ? 'yorumi_vault_continue_watching' : 'yorumi_continue_watching';
        return `${storageKey}:${localStorage.getItem(storageKey) ?? ''}`;
    } catch {
        return '';
    }
};
const getWatchHistorySnapshot = (): WatchProgress[] => {
    const rawKey = getRawWatchHistoryKey();
    if (watchHistoryCache && watchHistoryCache.rawKey === rawKey) {
        return watchHistoryCache.items;
    }
    const items = storage.getContinueWatching();
    watchHistoryCache = { rawKey, items };
    return items;
};
const subscribeWatchHistory = (listener: () => void) => {
    const handle = () => {
        if (!watchHistoryCache || watchHistoryCache.rawKey !== getRawWatchHistoryKey()) {
            listener();
        }
    };
    window.addEventListener('yorumi-storage-updated', handle);
    window.addEventListener('yorumi-offline-history-restored', handle);
    return () => {
        window.removeEventListener('yorumi-storage-updated', handle);
        window.removeEventListener('yorumi-offline-history-restored', handle);
    };
};

// Details and Spotlight only need local history, without episode metadata requests.
export function useWatchHistory() {
    const continueWatchingList = useSyncExternalStore(
        subscribeWatchHistory,
        getWatchHistorySnapshot,
        getWatchHistorySnapshot
    );
    return { continueWatchingList };
}

export function findWatchResume(history: WatchProgress[], anime: Anime) {
    return history.find(item => {
        if (!(item.episodeNumber > 0)) return false;
        if (item.anilistId && anime.id) return String(item.anilistId) === String(anime.id);
        if (item.malId && anime.mal_id) return String(item.malId) === String(anime.mal_id);
        return item.animeId === String(anime.mal_id || anime.id);
    });
}

export function useContinueWatching() {
    const { recordActivity } = useActivityHistory();
    const { continueWatchingList } = useWatchHistory();
    const [episodeMetadata, setEpisodeMetadata] = useState<Record<string, AnimeMetadataPayload>>({});
    const requestedMetaKeysRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;
        let active = true;
        const pending: Array<{ key: string; promise: Promise<AnimeMetadataPayload | null> }> = [];
        for (const item of continueWatchingList) {
            const legacyMalId = !item.anilistId && !item.malId && /^\d+$/.test(item.animeId) ? Number(item.animeId) : undefined;
            const anilistId = item.anilistId;
            const malId = item.malId || legacyMalId;
            if (!anilistId && !malId) continue;
            const key = `${item.animeId}:${item.episodeNumber}`;
            if (requestedMetaKeysRef.current.has(key)) continue;
            requestedMetaKeysRef.current.add(key);
            pending.push({ key, promise: episodeMetadataService.getEpisodeMetadata(anilistId, malId).catch(() => null) });
        }
        if (pending.length === 0) return;

        void Promise.all(pending.map(async ({ key, promise }) => ({ key, data: await promise }))).then((results) => {
            if (!active) return;
            const patch: Record<string, AnimeMetadataPayload> = {};
            let hasUpdates = false;
            for (const { key, data } of results) {
                if (data) {
                    patch[key] = data;
                    hasUpdates = true;
                }
            }
            if (hasUpdates) {
                setEpisodeMetadata((current) => ({ ...current, ...patch }));
            }
        });
        return () => { active = false; };
    }, [continueWatchingList]);

    const enrichedContinueWatchingList = useMemo(() => continueWatchingList.map((item) => {
        const metadata = episodeMetadata[`${item.animeId}:${item.episodeNumber}`];
        const meta = metadata?.episodes.get(item.episodeNumber) || metadata?.absoluteEpisodes.get(item.episodeNumber);
        return {
            ...item,
            anilistId: item.anilistId || metadata?.anilistId,
            malId: item.malId || metadata?.malId,
            episodeThumbnail: meta?.thumbnail || item.episodeThumbnail,
            seasonNumber: item.seasonNumber ?? meta?.seasonNumber,
            seasonEpisodeNumber: item.seasonEpisodeNumber ?? meta?.episodeNumber,
        };
    }), [continueWatchingList, episodeMetadata]);

    const saveProgress = useCallback(async (anime: Anime, episode: Episode, playback?: PlaybackProgress) => {
        const image = anime.anilist_banner_image || anime.images?.jpg?.large_image_url || '';
        const poster = anime.images?.jpg?.image_url || anime.images?.jpg?.large_image_url || '';

        const parseEpisodeNumber = (value: unknown): number => {
            if (typeof value === 'number' && Number.isFinite(value)) return value;
            const raw = String(value ?? '').trim();
            const direct = Number(raw);
            if (Number.isFinite(direct)) return direct;
            const match = raw.match(/(\d+(?:\.\d+)?)/);
            return match ? Number(match[1]) : 0;
        };

        const validId = anime.mal_id || anime.id;
        if (!validId) return;

        const normalizedPosition = Number.isFinite(playback?.positionSeconds)
            ? Math.max(0, Math.floor(Number(playback?.positionSeconds)))
            : undefined;
        const normalizedDuration = Number.isFinite(playback?.durationSeconds)
            ? Math.max(0, Math.floor(Number(playback?.durationSeconds)))
            : undefined;

        const progress: WatchProgress = {
            animeId: validId.toString(),
            episodeId: episode.session || ('id' in episode ? String((episode as { id?: string | number }).id || '') : ''),
            episodeNumber: parseEpisodeNumber(episode.episodeNumber),
            timestamp: Date.now(),
            lastWatched: Date.now(),
            animeTitle: anime.title,
            animeImage: image,
            animePoster: poster,
            episodeThumbnail: episode.thumbnail || episode.snapshot,
            seasonNumber: episode.tmdbSeason,
            seasonEpisodeNumber: episode.tmdbEpisode,
            anilistId: anime.id || undefined,
            malId: anime.mal_id || undefined,
            totalCount: typeof anime.episodes === 'number' && anime.episodes > 0 ? anime.episodes : undefined,
            mediaStatus: anime.status,
            positionSeconds: normalizedPosition,
            durationSeconds: normalizedDuration
        };

        // storage.saveProgress persists to localStorage + IndexedDB offline mirror
        storage.saveProgress(progress);

        // Cache poster locally so History & Continue Watching render offline
        if (typeof navigator === 'undefined' || navigator.onLine) {
            const posterToCache = poster || image;
            if (posterToCache) {
                void cacheImage(posterToCache).catch(() => undefined);
            }
        }

        const genreNames = (anime.genres || [])
            .map((g) => (typeof g === 'string' ? g : g?.name))
            .filter((name): name is string => Boolean(name && name.trim()));
        if (genreNames.length > 0) {
            const nextCache = { ...storage.getAnimeGenreCache() };
            nextCache[validId.toString()] = genreNames;
            if (anime.id && String(anime.id) !== validId.toString()) {
                nextCache[String(anime.id)] = genreNames;
            }
            storage.setAnimeGenreCache(nextCache);
        }

        try {
            await recordActivity(`anime:${validId}:ep:${progress.episodeNumber}`);
        } catch (error) {
            console.error('Failed to record activity:', error);
        }
    }, [recordActivity]);

    const removeFromHistory = useCallback(async (malId: number | string) => {
        storage.removeFromContinueWatching(malId.toString());
    }, []);

    return {
        continueWatchingList: enrichedContinueWatchingList,
        saveProgress,
        removeFromHistory
    };
}
