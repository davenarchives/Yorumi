import { runDownloadWorkers } from '../services/downloadWorkers';
import { addDownloadedSeries, repairDownloadedLibrary } from '../utils/downloadLibrary';
import { useState, useEffect, useCallback } from 'react';
import {
    lnDownloadService,
    type DownloadedLNChapter,
    type ActiveLNDownloadProgress,
} from '../services/lnDownloadService';
import type { LNChapter } from '../types/ln';
import {
    completeDownloadNotification,
    failDownloadNotification,
    showDownloadNotification,
    updateDownloadNotification,
} from '../platform/downloadNotification';

const controllers = new Map<string, AbortController>();
const activeLNDownloadsMap = new Map<string, ActiveLNDownloadProgress>();
const listeners = new Set<() => void>();

function notifyListeners() {
    listeners.forEach((fn) => fn());
}

export function useLNDownloads() {
    const [downloads, setDownloads] = useState<DownloadedLNChapter[]>([]);
    const [activeDownloads, setActiveDownloads] = useState<Map<string, ActiveLNDownloadProgress>>(
        new Map(activeLNDownloadsMap)
    );
    const [loading, setLoading] = useState(true);

    const loadDownloads = useCallback(async () => {
        try {
            const list = await lnDownloadService.getDownloads();
            setDownloads(list);
            repairDownloadedLibrary('ln', list, row => ({
                id: row.novelId, title: row.novelTitle, image: row.novelImage, downloadedAt: row.downloadedAt,
            }));
        } catch (err) {
            console.error('Failed to load LN downloads:', err);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadDownloads();
        void lnDownloadService.syncExistingDownloadsToDisk();

        const handleUpdate = () => {
            loadDownloads();
        };

        const handleGlobalProgress = () => {
            setActiveDownloads(new Map(activeLNDownloadsMap));
        };

        listeners.add(handleGlobalProgress);
        window.addEventListener('yorumi-ln-downloads-updated', handleUpdate);

        return () => {
            listeners.delete(handleGlobalProgress);
            window.removeEventListener('yorumi-ln-downloads-updated', handleUpdate);
        };
    }, [loadDownloads]);

    const isChapterDownloaded = useCallback(
        (novelId: string | number | undefined, chapterId: string | number | undefined): boolean => {
            if (!downloads || downloads.length === 0 || !novelId || !chapterId) return false;
            const targetKey = lnDownloadService.getChapterKey(novelId, chapterId);
            return downloads.some((d) => d.id === targetKey || (String(d.novelId) === String(novelId) && String(d.chapterId) === String(chapterId)));
        },
        [downloads]
    );

    const getDownloadProgress = useCallback(
        (novelId: string | number | undefined, chapterId: string | number | undefined): ActiveLNDownloadProgress | undefined => {
            if (!novelId || !chapterId) return undefined;
            const targetKey = lnDownloadService.getChapterKey(novelId, chapterId);
            return activeDownloads.get(targetKey);
        },
        [activeDownloads]
    );

    const startDownload = useCallback(
        async (params: {
            novelId: string | number;
            novelTitle: string;
            novelImage: string;
            chapter: LNChapter;
            silentNotification?: boolean;
        }) => {
            const key = lnDownloadService.getChapterKey(params.novelId, params.chapter.id);

            if (controllers.has(key)) return;
            const controller = new AbortController();
            controllers.set(key, controller);
            const initialProg: ActiveLNDownloadProgress = {
                novelId: String(params.novelId),
                novelTitle: params.novelTitle,
                chapterId: String(params.chapter.id),
                chapterTitle: params.chapter.title,
                cover: params.novelImage,
                progress: 0,
                status: 'downloading',
            };
            activeLNDownloadsMap.set(key, initialProg);
            notifyListeners();

            const notificationBase = {
                mediaType: 'ln' as const,
                animeId: String(params.novelId),
                episodeNumber: 0,
                animeTitle: params.novelTitle,
                episodeTitle: params.chapter.title,
            };
            if (!params.silentNotification) {
                void showDownloadNotification({ ...notificationBase, progress: 1 });
            }

            try {
                const downloaded = await lnDownloadService.downloadChapter({ ...params, signal: controller.signal }, (progress) => {
                    if (controller.signal.aborted) return;
                    activeLNDownloadsMap.set(key, { ...progress, cover: params.novelImage, novelTitle: params.novelTitle });
                    notifyListeners();
                    if (!params.silentNotification && progress.status === 'downloading') {
                        void updateDownloadNotification({ ...notificationBase, progress: Math.max(1, progress.progress) });
                    }
                });

                addDownloadedSeries('ln', params.novelId, params.novelTitle, params.novelImage);
                if (!params.silentNotification) {
                    void completeDownloadNotification({ ...notificationBase, progress: 100 });
                }

                const finished = activeLNDownloadsMap.get(key);
                setTimeout(() => {
                    if (activeLNDownloadsMap.get(key) !== finished) return;
                    activeLNDownloadsMap.delete(key);
                    notifyListeners();
                }, 1500);

                return downloaded;
            } catch (error) {
                if (controller.signal.aborted) return;
                const failed = { ...initialProg, status: 'error' as const, error: error instanceof Error ? error.message : 'Download failed' };
                activeLNDownloadsMap.set(key, failed);
                notifyListeners();
                console.error(`LN chapter download failed for ${params.chapter.title}:`, error);
                if (!params.silentNotification) {
                    void failDownloadNotification({
                        ...notificationBase,
                        progress: 0,
                        message: error instanceof Error ? error.message : 'Download failed',
                    });
                }
                setTimeout(() => {
                    if (activeLNDownloadsMap.get(key) !== failed) return;
                    activeLNDownloadsMap.delete(key);
                    notifyListeners();
                }, 15_000);
                throw error;
            } finally {
                controllers.delete(key);
            }
        },
        []
    );

    const downloadAll = useCallback(
        async (
            novel: { id: string | number; title: string; image?: string },
            chapters: LNChapter[]
        ) => {
            const unDownloadedChapters = chapters.filter(
                (ch) => !isChapterDownloaded(novel.id, ch.id) && !getDownloadProgress(novel.id, ch.id)
            );

            if (unDownloadedChapters.length === 0) return;

            // Set all active states immediately
            unDownloadedChapters.forEach((ch) => {
                const key = lnDownloadService.getChapterKey(novel.id, ch.id);
                activeLNDownloadsMap.set(key, {
                    novelId: String(novel.id),
                    novelTitle: novel.title,
                    chapterId: String(ch.id),
                    chapterTitle: ch.title,
                    progress: 0,
                    status: 'queued',
                    cover: novel.image,
                });
            });
            notifyListeners();

            const total = unDownloadedChapters.length;
            let completed = 0;
            const batchNotifBase = {
                mediaType: 'ln' as const,
                animeId: String(novel.id),
                episodeNumber: 0,
                animeTitle: novel.title,
            };
            void showDownloadNotification({
                ...batchNotifBase,
                episodeTitle: total === 1 ? unDownloadedChapters[0].title : `${unDownloadedChapters[0].title} (0/${total})`,
                progress: 1,
            });

            // Novel sources rate-limit aggressively; a small queue keeps
            // bulk downloads reliable while still allowing some concurrency.
            await runDownloadWorkers(unDownloadedChapters, 2, async (ch) => {
                const key = lnDownloadService.getChapterKey(novel.id, ch.id);
                if (activeLNDownloadsMap.get(key)?.status !== 'queued') return;
                const saved = await startDownload({
                    novelId: novel.id,
                    novelTitle: novel.title,
                    novelImage: novel.image || '',
                    chapter: ch,
                    silentNotification: true,
                });
                if (!saved) return;
                completed += 1;
                const pct = Math.min(99, Math.round((completed / total) * 100));
                void updateDownloadNotification({
                    ...batchNotifBase,
                    episodeTitle: total === 1 ? ch.title : `${ch.title} (${completed}/${total})`,
                    progress: Math.max(1, pct),
                });
            }, true);

            if (completed === total) {
                void completeDownloadNotification({
                    ...batchNotifBase,
                    episodeTitle: completed === 1 ? unDownloadedChapters[0].title : `${completed} chapters`,
                    progress: 100,
                });
            } else {
                void failDownloadNotification({
                    ...batchNotifBase,
                    episodeTitle: total === 1 ? unDownloadedChapters[0].title : `${total} chapters`,
                    progress: 0,
                    message: `Saved ${completed} of ${total} chapters`,
                });
            }
        },
        [isChapterDownloaded, getDownloadProgress, startDownload]
    );

    const cancelDownload = useCallback((novelId: string | number, chapterId: string | number) => {
        const key = lnDownloadService.getChapterKey(novelId, chapterId);
        controllers.get(key)?.abort();
        activeLNDownloadsMap.delete(key);
        notifyListeners();
    }, []);

    const deleteDownload = useCallback(async (novelId: string | number, chapterId: string | number) => {
        try {
            await lnDownloadService.deleteDownload(novelId, chapterId);
        } catch (error) {
            console.error('Failed to delete LN chapter download:', error);
        }
    }, []);

    return {
        downloads,
        activeDownloads,
        loading,
        isChapterDownloaded,
        getDownloadProgress,
        startDownload,
        cancelDownload,
        downloadAll,
        deleteDownload,
        refreshDownloads: loadDownloads,
    };
}
