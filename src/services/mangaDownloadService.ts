import { retryTransfer, runDownloadWorkers } from './downloadWorkers';
// IndexedDB storage and downloader for offline Manga chapters
import type { MangaPage, MangaChapter } from '../types/manga';
import { mangaService } from './mangaService';
import { supportsReadingExports, exportMangaPage, deleteReadingExport } from '../platform/tauri/readingExports';
import { API_BASE, API_ORIGIN } from '../config/api';
import { createLocalMediaProxyUrl } from '../platform/localMediaProxy';
import { isNativeMobile, isTauri } from '../platform/runtime';
import { createDownloadIndex, downloadCovers } from './downloadIndex';
import { cacheImage } from './offlineImageCache';
import { cancelNativeDownload, deleteNativeDownload, downloadToNativeStorage, isAndroidDownloadStorageAvailable } from '../platform/nativeDownloadStorage';

export interface DownloadedMangaPage {
    pageNumber: number;
    imageUrl: string;
    blob?: Blob;
    dataUrl?: string;
    filePath?: string;
}

const nativeFileUrl = (filePath: string) => isTauri()
    ? `http://yorumi-media.localhost/local-file?path=${encodeURIComponent(filePath)}`
    : `http://127.0.0.1:18765/file?path=${encodeURIComponent(filePath)}`;

export interface DownloadedMangaChapter {
    id: string; // Format: `${mangaId}_ch_${chapterId}`
    mangaId: string;
    mangaTitle: string;
    mangaImage: string;
    chapterId: string;
    chapterTitle: string;
    chapterNumber?: number | string;
    chapterUrl: string;
    pages: DownloadedMangaPage[];
    totalPages: number;
    downloadedAt: number;
    fileSize?: number;
}

export interface ActiveMangaDownloadProgress {
    mangaId: string;
    mangaTitle?: string;
    chapterId: string;
    chapterTitle: string;
    progress: number; // 0 to 100
    cover?: string;
    status: 'queued' | 'downloading' | 'completed' | 'error';
    downloadedPages: number;
    totalPages: number;
    error?: string;
}

const DB_NAME = 'yorumi_manga_downloads_v1';
const STORE_NAME = 'chapters';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function getDB(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB is not supported'));
            return;
        }

        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                store.createIndex('mangaId', 'mangaId', { unique: false });
                store.createIndex('downloadedAt', 'downloadedAt', { unique: false });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

    return dbPromise;
}

async function getProxiedImageUrl(rawUrl: string): Promise<string> {
    if (!rawUrl) return '';
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return rawUrl;
    if (isTauri() && isAndroidDownloadStorageAvailable() && /^https?:\/\/yorumi-media\.localhost\//i.test(rawUrl)) {
        return new URL(rawUrl).searchParams.get('url') || rawUrl;
    }
    if (isTauri() && (isAndroidDownloadStorageAvailable() || rawUrl.startsWith('yorumi-media:') || rawUrl.startsWith('http://yorumi-media.localhost/'))) return rawUrl;
    if (isNativeMobile()) {
        if (/^https?:\/\/(?:127\.0\.0\.1|localhost):18765\//i.test(rawUrl)) return rawUrl;
        return createLocalMediaProxyUrl(rawUrl, 'https://mangakatana.com/');
    }
    if (rawUrl.startsWith('/')) {
        return `${API_ORIGIN}${rawUrl}`;
    }
    if (rawUrl.startsWith('http') && !rawUrl.includes('localhost:3001') && !rawUrl.includes('127.0.0.1:3001') && !rawUrl.startsWith(API_ORIGIN)) {
        return `${API_BASE}/scraper/proxy?url=${encodeURIComponent(rawUrl)}`;
    }
    return rawUrl;
}

const chapters = createDownloadIndex<DownloadedMangaChapter>(getDB, STORE_NAME, item => ({
    ...item, pages: [],
}));

export const mangaDownloadService = {
    getChapterKey(mangaId: string | number, chapterId: string | number): string {
        const m = String(mangaId || '').trim();
        const c = String(chapterId || '').trim();
        return `${m}_ch_${c}`;
    },

    async getDownloads(): Promise<DownloadedMangaChapter[]> {
        const items = await chapters.list();
        const covers = await downloadCovers(items.map(item => item.mangaImage));
        return items.map(item => ({ ...item, mangaImage: covers.get(item.mangaImage) || item.mangaImage }));
    },

    async getChapter(
        mangaId: string | number | undefined,
        chapterId: string | number,
        chapterUrl?: string,
        mangaTitle?: string,
        alternateMangaIds?: Array<string | number | undefined | null>
    ): Promise<DownloadedMangaChapter | undefined> {
        try {
            let chapter: DownloadedMangaChapter | undefined;

            const candidateMangaIds = Array.from(
                new Set(
                    [mangaId, ...(alternateMangaIds || [])]
                        .map((v) => String(v ?? '').trim())
                        .filter((v) => v !== '' && v !== '0' && v !== 'undefined' && v !== 'null')
                )
            );

            for (const candidateId of candidateMangaIds) {
                const key = this.getChapterKey(candidateId, chapterId);
                chapter = await chapters.get(key);
                if (chapter) break;
            }

            // Match against lightweight rows, then read only the chosen chapter.
            if (!chapter) {
                const all = await chapters.list();
                const strChId = String(chapterId || '').trim();
                const strChUrl = String(chapterUrl || '').trim();
                const isUniqueUrl = /^https?:\/\//i.test(strChUrl) || (strChUrl.includes('/') && strChUrl.length > 12);
                const normTitle = (v?: string) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
                const targetTitle = normTitle(mangaTitle);
                const idSet = new Set(candidateMangaIds.map((id) => id.toLowerCase()));

                const match = all.find((c) => {
                    const savedUrl = String(c.chapterUrl || '').trim();
                    if (isUniqueUrl && savedUrl && savedUrl === strChUrl) {
                        return true;
                    }
                    if (!strChId) return false;
                    const chMatches = String(c.chapterId).trim() === strChId || c.id.endsWith(`_ch_${strChId}`);
                    if (!chMatches) return false;

                    const savedMangaId = String(c.mangaId || '').trim().toLowerCase();
                    const idMatches = Boolean(savedMangaId && idSet.has(savedMangaId));
                    const titleMatches = Boolean(targetTitle && normTitle(c.mangaTitle) === targetTitle);
                    return idMatches || titleMatches;
                });
                if (match) chapter = await chapters.get(match.id);
            }

            if (chapter && chapter.pages && chapter.pages.length > 0) {
                chapter.pages = chapter.pages.map((p) => {
                    if (p.filePath) {
                        return { ...p, imageUrl: nativeFileUrl(p.filePath) };
                    }
                    if (p.blob) {
                        return {
                            ...p,
                            imageUrl: URL.createObjectURL(p.blob),
                        };
                    }
                    return p;
                });
            }

            return chapter;
        } catch {
            return undefined;
        }
    },

    async isChapterDownloaded(mangaId: string | number, chapterId: string | number): Promise<boolean> {
        const ch = await chapters.get(this.getChapterKey(mangaId, chapterId));
        return Boolean(ch && ch.pages && ch.pages.length > 0);
    },

    async downloadChapter(
        params: {
            mangaId: string | number;
            mangaTitle: string;
            mangaImage: string;
            chapter: MangaChapter;
            signal?: AbortSignal;
        },
        onProgress?: (progress: ActiveMangaDownloadProgress) => void
    ): Promise<DownloadedMangaChapter> {
        if (params.mangaImage) {
            cacheImage(params.mangaImage).catch(() => undefined);
        }

        const key = this.getChapterKey(params.mangaId, params.chapter.id);
        const chapterNumMatch = params.chapter.title.match(/Chapter\s+(\d+[.]?\d*)/i);
        const chapterNum = chapterNumMatch ? chapterNumMatch[1] : undefined;

        onProgress?.({
            mangaId: String(params.mangaId),
            chapterId: String(params.chapter.id),
            chapterTitle: params.chapter.title,
            progress: 5,
            status: 'downloading',
            downloadedPages: 0,
            totalPages: 0,
        });

        // 1. Fetch chapter pages
        const resData = await mangaService.getChapterPages(params.chapter.url);
        const rawPages: MangaPage[] = Array.isArray(resData) ? resData : resData?.pages || [];
        if (!rawPages || rawPages.length === 0) {
            throw new Error('No pages found in chapter');
        }

        const totalPages = rawPages.length;
        const downloadedPages: DownloadedMangaPage[] = [];
        let totalBytes = 0;

        // Four continuous workers keep slow pages from stalling an entire batch.
        let finished = 0;
        await runDownloadWorkers(rawPages, 4, async (page, pageIndex) => {
            const operationId = `manga:${key}:${page.pageNumber}`;
            const cancel = () => void cancelNativeDownload(operationId).catch(() => undefined);
            params.signal?.addEventListener('abort', cancel, { once: true });
            try {
                const proxiedUrl = await getProxiedImageUrl(page.imageUrl);
                if (isAndroidDownloadStorageAvailable()) {
                    const extensionMatch = page.imageUrl.match(/\.(png|webp|jpe?g)(?:[?#]|$)/i);
                    const extension = extensionMatch?.[1]?.toLowerCase().replace('jpeg', 'jpg') || 'jpg';
                    const result = await retryTransfer(() => downloadToNativeStorage({
                        operationId,
                        url: proxiedUrl,
                        referer: params.chapter.url || 'https://mangakatana.com/',
                        relativePath: `Manga/${params.mangaId}/${params.chapter.id}/${String(page.pageNumber).padStart(3, '0')}.${extension}`,
                    }), params.signal);
                    totalBytes += result.fileSize;
                    downloadedPages[pageIndex] = {
                        pageNumber: page.pageNumber, imageUrl: result.fileUrl, filePath: result.filePath,
                    };
                } else {
                    const blob = await retryTransfer(async () => {
                        const res = await fetch(proxiedUrl, { signal: params.signal });
                        if (!res.ok) throw new Error(`HTTP ${res.status} for page ${page.pageNumber}`);
                        const image = await res.blob();
                        if (!image.size) throw new Error('Empty page');
                        return image;
                    }, params.signal);
                    totalBytes += blob.size;
                    downloadedPages[pageIndex] = { pageNumber: page.pageNumber, imageUrl: page.imageUrl, blob };
                }
            } finally {
                params.signal?.removeEventListener('abort', cancel);
            }
            params.signal?.throwIfAborted();
            finished++;
            onProgress?.({
                mangaId: String(params.mangaId),
                chapterId: String(params.chapter.id),
                chapterTitle: params.chapter.title,
                progress: Math.round(5 + 90 * finished / totalPages),
                status: 'downloading',
                downloadedPages: finished,
                totalPages,
            });
        });
        params.signal?.throwIfAborted();

        // 3. Save to IndexedDB
        const chapterRecord: DownloadedMangaChapter = {
            id: key,
            mangaId: String(params.mangaId),
            mangaTitle: params.mangaTitle,
            mangaImage: params.mangaImage,
            chapterId: String(params.chapter.id),
            chapterTitle: params.chapter.title,
            chapterNumber: chapterNum,
            chapterUrl: params.chapter.url,
            pages: downloadedPages,
            totalPages,
            downloadedAt: Date.now(),
            fileSize: totalBytes,
        };

        await chapters.save(chapterRecord);

        if (supportsReadingExports()) {
            await this.exportChapter(chapterRecord);
        }

        onProgress?.({
            mangaId: String(params.mangaId),
            chapterId: String(params.chapter.id),
            chapterTitle: params.chapter.title,
            progress: 100,
            status: 'completed',
            downloadedPages: totalPages,
            totalPages,
        });

        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('yorumi-manga-downloads-updated'));
        }

        return chapterRecord;
    },

    async exportChapter(chapter: DownloadedMangaChapter): Promise<void> {
        if (!chapter.pages.length) throw new Error('No manga pages to export');
        const identity = { title: chapter.mangaTitle, id: chapter.mangaId, chapter: chapter.chapterTitle, chapterId: chapter.chapterId };
        for (const page of chapter.pages) {
            if (!page.blob) throw new Error(`Page ${page.pageNumber} is unavailable for export`);
            const extension = page.blob.type.includes('png') ? 'png' : page.blob.type.includes('webp') ? 'webp' : 'jpg';
            await exportMangaPage(identity, { number: page.pageNumber, extension, bytes: Array.from(new Uint8Array(await page.blob.arrayBuffer())) });
        }
        localStorage.setItem(`yorumi_manga_export_${chapter.id}`, '1');
    },

    async syncExistingDownloadsToDisk(): Promise<void> {
        if (!supportsReadingExports()) return;
        for (const summary of await chapters.list()) {
            if (localStorage.getItem(`yorumi_manga_export_${summary.id}`)) continue;
            const chapter = await chapters.get(summary.id);
            if (!chapter) continue;
            try { await this.exportChapter(chapter); } catch (error) { console.warn('Unable to export existing manga chapter:', error); }
        }
    },

    async deleteDownload(mangaId: string | number, chapterId: string | number): Promise<void> {
        try {
            const key = this.getChapterKey(mangaId, chapterId);
            const chapter = await chapters.get(key);

            if (chapter && supportsReadingExports()) {
                await deleteReadingExport('Manga', { title: chapter.mangaTitle, id: chapter.mangaId, chapter: chapter.chapterTitle, chapterId: chapter.chapterId });
                localStorage.removeItem(`yorumi_manga_export_${chapter.id}`);
            }

            if (chapter?.pages) {
                for (const page of chapter.pages) await deleteNativeDownload(page.filePath);
            }

            await chapters.remove(key);

            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('yorumi-manga-downloads-updated'));
            }
        } catch (error) {
            console.error('Failed to delete manga chapter download:', error);
        }
    },
};
