import type { ReadProgress } from './storage';
import type { LNReadingProgress } from '../hooks/useContinueLNReading';

export interface SavedMangaPosition {
    pageIndex: number;
    totalPages: number;
    scrollRatio: number;
    readingMode?: string;
}

export interface SavedLNPosition {
    scrollRatio: number;
    scrollTop: number;
}

const normalizeTitleKey = (value?: string | null) =>
    String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

export const extractChapterNumberToken = (raw?: string | null): string => {
    const text = String(raw || '').trim();
    if (!text) return '';
    const explicit = text.match(/(?:chapter|ch\.?)\s*(\d+(?:\.\d+)?)/i);
    if (explicit) return explicit[1];
    const bare = text.match(/(\d+(?:\.\d+)?)/);
    return bare ? bare[1] : '';
};

export const clampScrollRatio = (value: unknown): number => {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.max(0, Math.min(1, num));
};

export const clampPageIndex = (pageIndex: unknown, totalPages?: number): number => {
    const num = Math.floor(Number(pageIndex));
    if (!Number.isFinite(num) || num < 0) return 0;
    if (typeof totalPages === 'number' && totalPages > 0) {
        return Math.min(num, totalPages - 1);
    }
    return num;
};

export function findSavedMangaPosition(
    list: ReadProgress[],
    series: {
        id?: string | number;
        mal_id?: string | number;
        scraper_id?: string;
        title?: string;
    },
    chapter: {
        id?: string;
        url?: string;
        title?: string;
        chapter?: string;
    },
): SavedMangaPosition | null {
    if (!Array.isArray(list) || list.length === 0) return null;

    const candidateIds = new Set(
        [series.scraper_id, series.id, series.mal_id]
            .map((v) => String(v ?? '').trim())
            .filter(Boolean)
    );
    const seriesTitleKey = normalizeTitleKey(series.title);
    const targetChapterId = String(chapter.id || chapter.url || '').trim();
    const targetChapterNum = extractChapterNumberToken(chapter.chapter || chapter.title || chapter.id);

    const matched = list.find((entry) => {
        const idMatches = candidateIds.has(String(entry.mangaId || '').trim());
        const titleMatches = Boolean(seriesTitleKey && normalizeTitleKey(entry.mangaTitle) === seriesTitleKey);
        if (!idMatches && !titleMatches) return false;

        if (targetChapterId && String(entry.chapterId || '').trim() === targetChapterId) {
            return true;
        }
        const entryNum = extractChapterNumberToken(entry.chapterNumber || entry.chapterId);
        return Boolean(targetChapterNum && entryNum && targetChapterNum === entryNum);
    });

    if (!matched) return null;
    const pageIndex = clampPageIndex(matched.pageIndex ?? 0);
    const scrollRatio = clampScrollRatio(matched.scrollRatio ?? 0);
    if (pageIndex === 0 && scrollRatio <= 0.01) return null;

    return {
        pageIndex,
        totalPages: Number(matched.totalPages || 0),
        scrollRatio,
        readingMode: matched.readingMode,
    };
}

export function findSavedLNPosition(
    list: LNReadingProgress[],
    novelId: string | number | undefined,
    chapterId: string,
    chapterNumber?: number,
): SavedLNPosition | null {
    if (!Array.isArray(list) || list.length === 0 || !novelId) return null;
    const idStr = String(novelId).trim();
    const matched = list.find((entry) => {
        if (String(entry.novelId).trim() !== idStr) return false;
        if (chapterId && String(entry.chapterId).trim() === String(chapterId).trim()) return true;
        if (typeof chapterNumber === 'number' && chapterNumber > 0 && Number(entry.chapterNumber) === chapterNumber) {
            return true;
        }
        return false;
    });

    if (!matched) return null;
    const scrollRatio = clampScrollRatio(matched.scrollRatio ?? 0);
    const scrollTop = Math.max(0, Number(matched.scrollTop ?? 0) || 0);
    if (scrollRatio <= 0.01 && scrollTop <= 10) return null;

    return { scrollRatio, scrollTop };
}
