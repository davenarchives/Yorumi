import { addDownloadedSeries, repairDownloadedLibrary } from '../utils/downloadLibrary';
import { useState, useEffect, useCallback } from 'react';
import { downloadService, isDownloadAnimeIdMatch, isDownloadTitleMatch, type DownloadedEpisode, type ActiveDownloadProgress } from '../services/downloadService';
import type { SubtitleTrack } from '../types/stream';
import {
    completeDownloadNotification,
    failDownloadNotification,
    onNativeDownloadControl,
    showDownloadNotification,
    updateDownloadNotification,
} from '../platform/downloadNotification';

const activeDownloadsMap = new Map<string, ActiveDownloadProgress>();
const listeners = new Set<() => void>();
let animeDownloadQueue: Promise<void> = Promise.resolve();

// A page reload discards queued requests and the completion handler that
// records a finished native file in IndexedDB.
export function hasPendingAnimeDownloads() {
    for (const item of activeDownloadsMap.values()) {
        if (['queued', 'downloading', 'paused', 'saving'].includes(item.status)) return true;
    }
    return false;
}

function notifyListeners() {
    listeners.forEach((fn) => fn());
}

// Reserve all selected episodes before resolving streams. URLs are resolved only
// near the front of the queue so expiring links are not held for an entire series.
export function reserveEpisodes(animeId: string, animeTitle: string, cover: string, episodes: { number: number; title: string }[]) {
    const reservations = new Map<number, ActiveDownloadProgress>();
    for (const ep of episodes) {
        const key = downloadService.getEpisodeKey(animeId, ep.number);
        const current = activeDownloadsMap.get(key);
        if (current && current.status !== 'error') continue;
        const row: ActiveDownloadProgress = {
            animeId, animeTitle, cover, episodeNumber: ep.number, episodeTitle: ep.title,
            status: 'queued', progress: 0, receivedBytes: 0, totalBytes: 0,
        };
        activeDownloadsMap.set(key, row);
        reservations.set(ep.number, row);
    }
    notifyListeners();
    return (number: number, action: 'check' | 'claim' | 'fail', error?: string) => {
        const key = downloadService.getEpisodeKey(animeId, number);
        const row = reservations.get(number);
        if (!row || activeDownloadsMap.get(key) !== row) return false;
        if (action === 'claim') activeDownloadsMap.delete(key);
        if (action === 'fail') {
            const failed = { ...row, status: 'error' as const, error };
            activeDownloadsMap.set(key, failed);
            notifyListeners();
            setTimeout(() => {
                if (activeDownloadsMap.get(key) !== failed) return;
                activeDownloadsMap.delete(key);
                notifyListeners();
            }, 15_000);
        }
        return true;
    };
}

export function useDownloads() {
    const [downloads, setDownloads] = useState<DownloadedEpisode[]>([]);
    const [activeDownloads, setActiveDownloads] = useState<Map<string, ActiveDownloadProgress>>(new Map(activeDownloadsMap));
    const [loading, setLoading] = useState(true);

    const loadDownloads = useCallback(async () => {
        try {
            const list = await downloadService.getDownloads();
            setDownloads(list);
            repairDownloadedLibrary('anime', list, row => ({
                id: row.animeId, title: row.animeTitle, image: row.animeImage, downloadedAt: row.downloadedAt,
            }));
        } catch (err) {
            console.error('Failed to load downloads:', err);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadDownloads();

        const handleUpdate = () => {
            loadDownloads();
        };

        const handleGlobalProgress = () => {
            setActiveDownloads(new Map(activeDownloadsMap));
        };

        listeners.add(handleGlobalProgress);
        window.addEventListener('yorumi-downloads-updated', handleUpdate);

        return () => {
            listeners.delete(handleGlobalProgress);
            window.removeEventListener('yorumi-downloads-updated', handleUpdate);
        };
    }, [loadDownloads]);

    useEffect(() => {
        let handle: { remove: () => Promise<void> } | null = null;
        void onNativeDownloadControl(({ animeId, episodeNumber, paused }) => {
            downloadService.setDownloadPaused(animeId, episodeNumber, paused);
        }).then((listener) => { handle = listener; });
        return () => { void handle?.remove(); };
    }, []);

    const isEpisodeDownloaded = useCallback(
        (
            animeId: string | number | undefined,
            episodeNumber: number | string | undefined,
            animeTitle?: string,
            anilistId?: number | string,
            alternateEpNumbers?: (number | string | undefined)[]
        ): boolean => {
            if (!downloads || downloads.length === 0) return false;
            const epNums = [episodeNumber, ...(alternateEpNumbers || [])]
                .map((n) => Number(n))
                .filter((n) => Number.isFinite(n) && n > 0);

            const targetId = String(animeId || '').trim().toLowerCase();
            const anilistStr = anilistId ? String(anilistId).trim().toLowerCase() : '';

            return downloads.some((d) => {
                const dEp = Number(d.episodeNumber);
                if (!epNums.includes(dEp)) return false;

                const dAnimeId = String(d.animeId || '').trim().toLowerCase();
                const dKey = String(d.id || '').toLowerCase();

                if (targetId && (isDownloadAnimeIdMatch(dAnimeId, targetId, anilistStr) || dKey.startsWith(`${targetId}_ep_`))) return true;
                if (anilistStr && (dAnimeId === anilistStr || dKey.startsWith(`${anilistStr}_ep_`))) return true;
                if (!targetId && !anilistStr && animeTitle && isDownloadTitleMatch(d.animeTitle, animeTitle)) return true;

                return false;
            });
        },
        [downloads]
    );

    const getEpisodeDownload = useCallback(
        (
            animeId: string | number | undefined,
            episodeNumber: number | string | undefined,
            animeTitle?: string,
            anilistId?: number | string,
            alternateEpNumbers?: (number | string | undefined)[]
        ): DownloadedEpisode | undefined => {
            if (!downloads || downloads.length === 0) return undefined;
            const epNums = [episodeNumber, ...(alternateEpNumbers || [])]
                .map((n) => Number(n))
                .filter((n) => Number.isFinite(n) && n > 0);

            const targetId = String(animeId || '').trim().toLowerCase();
            const anilistStr = anilistId ? String(anilistId).trim().toLowerCase() : '';

            return downloads.find((d) => {
                const dEp = Number(d.episodeNumber);
                if (!epNums.includes(dEp)) return false;

                const dAnimeId = String(d.animeId || '').trim().toLowerCase();
                const dKey = String(d.id || '').toLowerCase();

                if (targetId && (isDownloadAnimeIdMatch(dAnimeId, targetId, anilistStr) || dKey.startsWith(`${targetId}_ep_`))) return true;
                if (anilistStr && (dAnimeId === anilistStr || dKey.startsWith(`${anilistStr}_ep_`))) return true;
                if (!targetId && !anilistStr && animeTitle && isDownloadTitleMatch(d.animeTitle, animeTitle)) return true;

                return false;
            });
        },
        [downloads]
    );

    const getDownloadProgress = useCallback(
        (
            animeId: string | number | undefined,
            episodeNumber: number | string | undefined,
            anilistId?: number | string,
            alternateEpNumbers?: (number | string | undefined)[],
            animeTitle?: string
        ): ActiveDownloadProgress | undefined => {
            const epNums = [episodeNumber, ...(alternateEpNumbers || [])]
                .map((n) => Number(n))
                .filter((n) => Number.isFinite(n) && n > 0);
            const strId = String(animeId || '').trim();
            const strAnilist = anilistId ? String(anilistId).trim() : '';

            for (const ep of epNums) {
                if (strId) {
                    const k1 = downloadService.getEpisodeKey(strId, ep);
                    const k2 = downloadService.getLegacyEpisodeKey(strId, ep, animeTitle);
                    if (activeDownloads.has(k1)) return activeDownloads.get(k1);
                    if (activeDownloads.has(k2)) return activeDownloads.get(k2);
                }
                if (strAnilist) {
                    const k1 = downloadService.getEpisodeKey(strAnilist, ep);
                    const k2 = downloadService.getLegacyEpisodeKey(strAnilist, ep, animeTitle);
                    if (activeDownloads.has(k1)) return activeDownloads.get(k1);
                    if (activeDownloads.has(k2)) return activeDownloads.get(k2);
                }
            }

            for (const prog of activeDownloads.values()) {
                if (epNums.includes(Number(prog.episodeNumber)) && isDownloadAnimeIdMatch(prog.animeId, strId, strAnilist)) {
                    return prog;
                }
            }

            return undefined;
        },
        [activeDownloads]
    );

    const startDownload = useCallback(
        async (params: {
            animeId: string;
            animeTitle: string;
            animeImage: string;
            episodeNumber: number;
            episodeTitle?: string;
            streamUrl: string;
            referer?: string;
            isHls?: boolean;
            quality?: string;
            audio?: 'sub' | 'dub';
            subtitles?: SubtitleTrack[];
        }) => {
            const key = downloadService.getEpisodeKey(params.animeId, params.episodeNumber);
            const legacyKey = downloadService.getLegacyEpisodeKey(params.animeId, params.episodeNumber, params.animeTitle);

            const existing = activeDownloadsMap.get(key);
            if (existing && existing.status !== 'error') return;
            const initialProg: ActiveDownloadProgress = {
                cover: params.animeImage,
                animeId: params.animeId,
                animeTitle: params.animeTitle,
                episodeNumber: params.episodeNumber,
                episodeTitle: params.episodeTitle,
                progress: 0,
                status: 'queued',
                receivedBytes: 0,
                totalBytes: 0,
            };
            activeDownloadsMap.set(key, initialProg);
            activeDownloadsMap.set(legacyKey, initialProg);
            notifyListeners();

            const runDownload = async () => {
                if (activeDownloadsMap.get(key) !== initialProg) return undefined;
                let startedProgress: ActiveDownloadProgress = { ...initialProg, status: 'downloading' };
                activeDownloadsMap.set(key, startedProgress);
                activeDownloadsMap.set(legacyKey, startedProgress);
                notifyListeners();

                const notificationBase = {
                    animeId: params.animeId,
                    episodeNumber: params.episodeNumber,
                    animeTitle: params.animeTitle,
                    episodeTitle: params.episodeTitle || `Episode ${params.episodeNumber}`,
                };
                void showDownloadNotification({ ...notificationBase, progress: 0 });

                try {
                    const downloaded = await downloadService.downloadStream(params, (progress) => {
                        if (activeDownloadsMap.get(key) !== startedProgress) return;
                        const enriched: ActiveDownloadProgress = {
                            ...progress,
                            cover: params.animeImage,
                            animeTitle: progress.animeTitle || params.animeTitle,
                            episodeTitle: progress.episodeTitle || params.episodeTitle,
                        };
                        startedProgress = enriched;
                        activeDownloadsMap.set(key, enriched);
                        activeDownloadsMap.set(legacyKey, enriched);
                        notifyListeners();
                        if (progress.status === 'downloading' || progress.status === 'paused' || progress.status === 'saving') {
                            void updateDownloadNotification({ ...notificationBase, progress: progress.progress });
                        }
                    });

                    if (activeDownloadsMap.get(key) !== startedProgress) {
                        await downloadService.deleteDownload(params.animeId, params.episodeNumber).catch(() => {});
                        return undefined;
                    }

                    addDownloadedSeries('anime', params.animeId, params.animeTitle, params.animeImage);
                    void completeDownloadNotification({ ...notificationBase, progress: 100 });
                    window.dispatchEvent(new CustomEvent('yorumi-downloads-updated'));

                    const completed = activeDownloadsMap.get(key);
                    setTimeout(() => {
                        if (activeDownloadsMap.get(key) === completed) activeDownloadsMap.delete(key);
                        if (activeDownloadsMap.get(legacyKey) === completed) activeDownloadsMap.delete(legacyKey);
                        notifyListeners();
                    }, 1500);

                    return downloaded;
                } catch (error) {
                    if (activeDownloadsMap.get(key) !== startedProgress) return undefined;
                    console.error('Download failed:', error);
                    const failedProgress: ActiveDownloadProgress = {
                        ...initialProg,
                        animeId: params.animeId,
                        episodeNumber: params.episodeNumber,
                        progress: 0,
                        status: 'error',
                        receivedBytes: 0,
                        totalBytes: 0,
                        error: error instanceof Error ? error.message : 'Download failed',
                    };
                    activeDownloadsMap.set(key, failedProgress);
                    activeDownloadsMap.set(legacyKey, failedProgress);
                    notifyListeners();
                    void failDownloadNotification({ ...notificationBase, progress: 0, message: failedProgress.error || 'Download failed' });
                    setTimeout(() => {
                        if (activeDownloadsMap.get(key) === failedProgress) activeDownloadsMap.delete(key);
                        if (activeDownloadsMap.get(legacyKey) === failedProgress) activeDownloadsMap.delete(legacyKey);
                        notifyListeners();
                    }, 10_000);
                    throw error;
                }
            };

            const queuedDownload = animeDownloadQueue.then(runDownload, runDownload);
            animeDownloadQueue = queuedDownload.then(() => undefined, () => undefined);
            return queuedDownload;
        },
        []
    );

    const cancelDownload = useCallback((animeId: string, episodeNumber: number, animeTitle?: string) => {
        const key = downloadService.getEpisodeKey(animeId, episodeNumber);
        const legacyKey = animeTitle ? downloadService.getLegacyEpisodeKey(animeId, episodeNumber, animeTitle) : '';
        const current = activeDownloadsMap.get(key);
        activeDownloadsMap.delete(key);
        if (legacyKey && activeDownloadsMap.get(legacyKey) === current) activeDownloadsMap.delete(legacyKey);
        downloadService.cancelDownload(animeId, episodeNumber);
        notifyListeners();
    }, []);

    const deleteDownload = useCallback(async (animeId: string, episodeNumber: number) => {
        try {
            await downloadService.deleteDownload(animeId, episodeNumber);
            window.dispatchEvent(new CustomEvent('yorumi-downloads-updated'));
        } catch (error) {
            console.error('Failed to delete download:', error);
        }
    }, []);

    return {
        downloads,
        activeDownloads,
        loading,
        isEpisodeDownloaded,
        getEpisodeDownload,
        getDownloadProgress,
        startDownload,
        cancelDownload,
        deleteDownload,
        refreshDownloads: loadDownloads,
    };
}
