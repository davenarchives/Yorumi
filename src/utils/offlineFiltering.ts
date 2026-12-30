import type { DownloadedEpisode } from '../services/downloadService';
import type { DownloadedMangaChapter } from '../services/mangaDownloadService';
import type { DownloadedLNChapter } from '../services/lnDownloadService';
import type { MangaChapter } from '../types/manga';
import type { LNChapter } from '../types/ln';

export function isPlayableAnimeDownload(d: DownloadedEpisode | null | undefined): boolean {
    if (!d) return false;
    if (d.playable === false) return false;
    return Boolean(
        d.playable === true
        || d.filePath
        || (d.videoBlob && d.videoBlob.size > 0)
        || Number(d.fileSize || 0) > 0
    );
}

export function isPlayableMangaDownload(d: DownloadedMangaChapter | null | undefined): boolean {
    if (!d) return false;
    return Boolean(
        Number(d.totalPages || 0) > 0
        || (Array.isArray(d.pages) && d.pages.length > 0)
        || Number(d.fileSize || 0) > 0
    );
}

export function isPlayableLNDownload(d: DownloadedLNChapter | null | undefined): boolean {
    if (!d) return false;
    return Boolean(
        d.filePath
        || (typeof d.content === 'string' && d.content.trim().length > 0)
        || Number(d.wordCount || 0) > 0
    );
}

export function filterAnimeEpisodesForOffline<
    T extends { episodeNumber: string; playbackEpisodeNumber?: number }
>(
    episodes: T[],
    matchingDownloads: DownloadedEpisode[],
    enrichEpisode: (ep: T, epNum: number) => T,
    buildFallbackEpisode: (d: DownloadedEpisode) => T,
): T[] {
    const playable = matchingDownloads.filter(isPlayableAnimeDownload);
    if (playable.length === 0) return [];

    const downloadedEpisodeSet = new Set(playable.map((d) => Number(d.episodeNumber)));
    const matchedNumbers = new Set<number>();
    const result: T[] = [];

    for (const ep of episodes) {
        const localNum = Number(ep.episodeNumber);
        const playbackNum = Number(ep.playbackEpisodeNumber);
        const matchedNum = downloadedEpisodeSet.has(playbackNum)
            ? playbackNum
            : downloadedEpisodeSet.has(localNum)
                ? localNum
                : NaN;
        if (Number.isFinite(matchedNum) && !matchedNumbers.has(matchedNum)) {
            matchedNumbers.add(matchedNum);
            result.push(enrichEpisode(ep, matchedNum));
        }
    }

    // Ensure every playable downloaded episode is visible even if cached metadata missed it
    for (const d of playable) {
        const epNum = Number(d.episodeNumber);
        if (!matchedNumbers.has(epNum)) {
            matchedNumbers.add(epNum);
            result.push(buildFallbackEpisode(d));
        }
    }

    result.sort((a, b) => {
        const numA = Number(a.playbackEpisodeNumber || a.episodeNumber || 0);
        const numB = Number(b.playbackEpisodeNumber || b.episodeNumber || 0);
        return numA - numB;
    });

    return result;
}

export function filterMangaChaptersForOffline(
    chapters: MangaChapter[],
    matchingDownloads: DownloadedMangaChapter[],
): MangaChapter[] {
    const playable = matchingDownloads.filter(isPlayableMangaDownload);
    if (playable.length === 0) return [];

    const byId = new Map<string, DownloadedMangaChapter>();
    const byUrl = new Map<string, DownloadedMangaChapter>();
    for (const d of playable) {
        if (d.chapterId) byId.set(String(d.chapterId), d);
        if (d.chapterUrl) byUrl.set(String(d.chapterUrl), d);
    }

    const seenDownloadIds = new Set<string>();
    const result: MangaChapter[] = [];

    for (const ch of chapters) {
        const hit = byId.get(String(ch.id)) || (ch.url ? byUrl.get(String(ch.url)) : undefined);
        if (hit && !seenDownloadIds.has(hit.id)) {
            seenDownloadIds.add(hit.id);
            result.push(ch);
        }
    }

    for (const d of playable) {
        if (!seenDownloadIds.has(d.id)) {
            seenDownloadIds.add(d.id);
            result.push({
                id: d.chapterId,
                title: d.chapterTitle,
                url: d.chapterUrl || d.id,
                uploadDate: 'Offline',
            });
        }
    }

    return result;
}

export function filterLNChaptersForOffline(
    chapters: LNChapter[],
    matchingDownloads: DownloadedLNChapter[],
): LNChapter[] {
    const playable = matchingDownloads.filter(isPlayableLNDownload);
    if (playable.length === 0) return [];

    const byId = new Map<string, DownloadedLNChapter>();
    const byNum = new Map<number, DownloadedLNChapter>();
    for (const d of playable) {
        if (d.chapterId) byId.set(String(d.chapterId), d);
        const num = Number(d.chapterNumber);
        if (Number.isFinite(num) && num > 0) byNum.set(num, d);
    }

    const seenDownloadIds = new Set<string>();
    const result: LNChapter[] = [];

    for (const ch of chapters) {
        const hit = byId.get(String(ch.id)) || (ch.number > 0 ? byNum.get(ch.number) : undefined);
        if (hit && !seenDownloadIds.has(hit.id)) {
            seenDownloadIds.add(hit.id);
            result.push(ch);
        }
    }

    for (const d of playable) {
        if (!seenDownloadIds.has(d.id)) {
            seenDownloadIds.add(d.id);
            result.push({
                id: d.chapterId,
                number: Number(d.chapterNumber || 0),
                title: d.chapterTitle,
                url: d.chapterId,
            });
        }
    }

    result.sort((a, b) => (a.number || 0) - (b.number || 0));
    return result;
}
