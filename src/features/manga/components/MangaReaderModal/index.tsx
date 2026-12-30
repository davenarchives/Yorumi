import { useState, useEffect, useRef, useCallback } from 'react';
import { X, ZoomIn, ZoomOut } from 'lucide-react';
import { useContinueReading } from '../../../../hooks/useContinueReading';
import type { Manga, MangaChapter, MangaPage } from '../../../../types/manga';
import ReaderHeader from './ReaderHeader';
import ReaderFooter from './ReaderFooter';
import PageViewer, { type MangaReadingMode, type PagePositionReport, type PageRestoreTarget } from './PageViewer';
import MangaInfoSidebar from './MangaInfoSidebar';
import ImageActionSheet from './ImageActionSheet';
import { clearMangaImagePrefetchCache } from '../../../../platform/mangaImageSaver';
import { useTitleLanguage } from '../../../../context/TitleLanguageContext';
import { getDisplayTitle } from '../../../../utils/titleLanguage';
import discordRPCService from '../../../../services/discordRPCService';
import { isNativeMobile } from '../../../../platform/runtime';
import { enterImmersiveMode, exitImmersiveMode } from '../../../../platform/immersiveMode';
import { storage } from '../../../../utils/storage';
import { extractChapterNumberToken, findSavedMangaPosition } from '../../../../utils/readingPosition';

const READING_MODE_KEY = 'yorumi_manga_reading_mode_v1';
const READING_MODE_OPTIONS: Array<{ id: MangaReadingMode; label: string }> = [
    { id: 'default', label: 'Default' },
    { id: 'paged-ltr', label: 'Paged (left to right)' },
    { id: 'paged-rtl', label: 'Paged (right to left)' },
    { id: 'paged-vertical', label: 'Paged (vertical)' },
    { id: 'longstrip', label: 'Long strip' },
    { id: 'longstrip-gaps', label: 'Long strip with gaps' },
];

const readSavedReadingMode = (): MangaReadingMode => {
    try {
        const raw = localStorage.getItem(READING_MODE_KEY) as MangaReadingMode | null;
        if (raw && READING_MODE_OPTIONS.some((opt) => opt.id === raw)) return raw;
    } catch {
        // Ignore storage errors
    }
    return 'default';
};

type FullscreenElement = HTMLDivElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
};

interface MangaReaderModalProps {
    isOpen: boolean;
    manga: Manga;
    chapters: MangaChapter[];
    currentChapter: MangaChapter | null;
    pages: MangaPage[];
    chapterSearchQuery: string;
    chaptersLoading: boolean;
    pagesLoading: boolean;
    zoomLevel: number;
    onClose: () => void;
    onChapterSearchChange: (query: string) => void;
    onLoadChapter: (chapter: MangaChapter) => void;
    onActiveChapterChange?: (chapter: MangaChapter) => void;
    onFetchChapterPages?: (chapter: MangaChapter) => Promise<MangaPage[]>;
    onPrefetchChapter: (chapter: MangaChapter) => void;
    onZoomIn: () => void;
    onZoomOut: () => void;
    readChapters?: Set<string>;
}

export default function MangaReaderModal({
    isOpen,
    manga,
    chapters,
    currentChapter,
    pages,
    chapterSearchQuery,
    chaptersLoading,
    pagesLoading,
    zoomLevel,
    onClose,
    onChapterSearchChange,
    onLoadChapter,
    onActiveChapterChange,
    onFetchChapterPages,
    onPrefetchChapter,
    onZoomIn,
    onZoomOut,
    readChapters = new Set()
}: MangaReaderModalProps) {
    const { language } = useTitleLanguage();
    // UI State
    const [showDetails, setShowDetails] = useState(false);
    const [showChapters, setShowChapters] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [readingMode, setReadingMode] = useState<MangaReadingMode>(readSavedReadingMode);
    const [pageIndex, setPageIndex] = useState(0);
    const [isHeaderVisible, setIsHeaderVisible] = useState(false);
    const [longPressedPage, setLongPressedPage] = useState<{ imageUrl: string; pageLabel: string } | null>(null);
    const [imageToast, setImageToast] = useState<{ message: string; isError?: boolean } | null>(null);
    const toastTimerRef = useRef<number | null>(null);

    const showImageToast = useCallback((message: string, isError?: boolean) => {
        setImageToast({ message, isError });
        if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = window.setTimeout(() => {
            toastTimerRef.current = null;
            setImageToast(null);
        }, 2800);
    }, []);

    const handleSelectReadingMode = (mode: MangaReadingMode) => {
        setReadingMode(mode);
        try {
            localStorage.setItem(READING_MODE_KEY, mode);
        } catch {
            // Ignore storage errors
        }
    };

    // Sync system bars visibility with reader UI on mobile
    useEffect(() => {
        if (!isNativeMobile()) return;
        if (isHeaderVisible) {
            exitImmersiveMode().catch(() => undefined);
        } else {
            enterImmersiveMode().catch(() => undefined);
        }
    }, [isHeaderVisible]);

    const lastScrollY = useRef(0);
    const readerRootRef = useRef<HTMLDivElement>(null);
    const fullscreenAttemptedRef = useRef(false);
    const { saveProgress } = useContinueReading();
    const [restoreTarget, setRestoreTarget] = useState<PageRestoreTarget | null>(null);
    const isRestoringRef = useRef(false);
    const latestPositionRef = useRef<PagePositionReport>({ pageIndex: 0, totalPages: 0, scrollRatio: 0 });
    const persistTimerRef = useRef<number | null>(null);
    const silentChapterUrlRef = useRef<string | null>(null);
    const currentChapterRef = useRef(currentChapter);
    currentChapterRef.current = currentChapter;
    const mangaRef = useRef(manga);
    mangaRef.current = manga;
    const readingModeRef = useRef(readingMode);
    readingModeRef.current = readingMode;
    const saveProgressRef = useRef(saveProgress);
    saveProgressRef.current = saveProgress;

    const persistCurrentPosition = useCallback((override?: PagePositionReport) => {
        const ch = currentChapterRef.current;
        const m = mangaRef.current;
        if (!ch || !m || !m.title || m.title === 'Unknown Title') return;
        const pos = override ?? latestPositionRef.current;
        const chapterNum = extractChapterNumberToken(ch.title || ch.id) || '1';
        void saveProgressRef.current(
            m,
            { id: ch.id, chapter: chapterNum, title: ch.title },
            {
                pageIndex: pos.pageIndex,
                totalPages: pos.totalPages || undefined,
                scrollRatio: pos.scrollRatio,
                readingMode: readingModeRef.current,
            },
        );
    }, []);

    // Discord Rich Presence update for Manga Reading (scoped to chapter changes to avoid per-page IPC spikes)
    useEffect(() => {
        if (isOpen && manga) {
            const title = getDisplayTitle(manga as unknown as Record<string, unknown>, language) || 'Manga';
            const chapterLabel = currentChapter ? (currentChapter.title || `Chapter ${currentChapter.id}`) : 'Reading';
            discordRPCService.setReadingManga(
                title,
                chapterLabel,
                undefined,
                pages.length > 0 ? pages.length : undefined
            );
        }
        return () => {
            if (isOpen) {
                discordRPCService.setBrowsing('Manga');
            }
        };
    }, [isOpen, manga, currentChapter, pages.length, language]);

    // On chapter change: look up saved position BEFORE saving so initial render NEVER overwrites saved progress with page 1.
    useEffect(() => {
        if (persistTimerRef.current !== null) {
            window.clearTimeout(persistTimerRef.current);
            persistTimerRef.current = null;
        }
        if (!currentChapter || !manga || !manga.title || manga.title === 'Unknown Title') return;
        const chapterNum = extractChapterNumberToken(currentChapter.title || currentChapter.id) || '1';

        // Seamless longstrip scroll into an adjacent chapter: do NOT jump/restore scroll position.
        if (silentChapterUrlRef.current && silentChapterUrlRef.current === currentChapter.url) {
            silentChapterUrlRef.current = null;
            isRestoringRef.current = false;
            setRestoreTarget(null);
            void saveProgressRef.current(
                manga,
                { id: currentChapter.id, chapter: chapterNum, title: currentChapter.title },
                {
                    pageIndex: latestPositionRef.current.pageIndex,
                    totalPages: latestPositionRef.current.totalPages || undefined,
                    scrollRatio: latestPositionRef.current.scrollRatio,
                    readingMode: readingModeRef.current,
                },
            );
            return;
        }

        const saved = findSavedMangaPosition(storage.getContinueReading(), manga, currentChapter);

        if (saved) {
            isRestoringRef.current = true;
            latestPositionRef.current = {
                pageIndex: saved.pageIndex,
                totalPages: saved.totalPages,
                scrollRatio: saved.scrollRatio,
            };
            setPageIndex(saved.pageIndex);
            setRestoreTarget({
                chapterUrl: currentChapter.url,
                pageIndex: saved.pageIndex,
                scrollRatio: saved.scrollRatio,
                nonce: Date.now(),
            });
            // Touch timestamp while preserving saved page/scroll
            void saveProgressRef.current(
                manga,
                { id: currentChapter.id, chapter: chapterNum, title: currentChapter.title },
                {
                    pageIndex: saved.pageIndex,
                    totalPages: saved.totalPages || undefined,
                    scrollRatio: saved.scrollRatio,
                    readingMode: readingModeRef.current,
                },
            );
        } else {
            isRestoringRef.current = false;
            latestPositionRef.current = { pageIndex: 0, totalPages: 0, scrollRatio: 0 };
            setPageIndex(0);
            setRestoreTarget(null);
            void saveProgressRef.current(
                manga,
                { id: currentChapter.id, chapter: chapterNum, title: currentChapter.title },
                {
                    pageIndex: 0,
                    scrollRatio: 0,
                    readingMode: readingModeRef.current,
                },
            );
        }
    }, [currentChapter?.url, currentChapter?.id, manga?.id, manga?.mal_id, manga?.title]);

    const handlePositionChange = useCallback((pos: PagePositionReport) => {
        if (isRestoringRef.current) return;
        latestPositionRef.current = pos;
        if (persistTimerRef.current !== null) return;
        persistTimerRef.current = window.setTimeout(() => {
            persistTimerRef.current = null;
            persistCurrentPosition();
        }, 600);
    }, [persistCurrentPosition]);

    // Flush reading position reliably on app background, tab hide, close, or unmount
    useEffect(() => {
        if (!isOpen) return;
        const flush = () => {
            if (persistTimerRef.current !== null) {
                window.clearTimeout(persistTimerRef.current);
                persistTimerRef.current = null;
            }
            if (!isRestoringRef.current) {
                persistCurrentPosition();
            }
        };
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') flush();
        };
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', flush);
        window.addEventListener('beforeunload', flush);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', flush);
            window.removeEventListener('beforeunload', flush);
            flush();
        };
    }, [isOpen, persistCurrentPosition]);

    // Preload adjacent pages in paged modes
    useEffect(() => {
        if (!readingMode.startsWith('paged') || pages.length === 0) return;
        [1, 2, 3].forEach(offset => {
            const idx = pageIndex + offset;
            if (idx < pages.length && pages[idx]?.imageUrl) {
                const img = new Image();
                img.src = pages[idx].imageUrl;
            }
        });
        if (pageIndex > 0 && pages[pageIndex - 1]?.imageUrl) {
            const img = new Image();
            img.src = pages[pageIndex - 1].imageUrl;
        }
    }, [pageIndex, pages, readingMode]);

    // Handle responsive state
    useEffect(() => {
        const handleResize = () => {
            if (window.innerWidth < 768) {
                setShowDetails(false);
                setShowChapters(false);
            }
        };
        if (isOpen && window.innerWidth < 768) {
            setShowDetails(false);
            setShowChapters(false);
        }
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [isOpen]);

    useEffect(() => {
        const fullscreenRoot = readerRootRef.current;

        return () => {
            if (toastTimerRef.current !== null) {
                window.clearTimeout(toastTimerRef.current);
                toastTimerRef.current = null;
            }
            clearMangaImagePrefetchCache();
            if (document.fullscreenElement === fullscreenRoot) {
                document.exitFullscreen().catch(() => undefined);
            }
        };
    }, []);

    if (!isOpen) return null;

    // Determine prev/next chapters
    const currentChapterIndex = chapters.findIndex(c => c.url === currentChapter?.url);
    const prevChapter = currentChapterIndex !== -1 && currentChapterIndex < chapters.length - 1
        ? chapters[currentChapterIndex + 1] : null;
    const nextChapter = currentChapterIndex !== -1 && currentChapterIndex > 0
        ? chapters[currentChapterIndex - 1] : null;

    const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
        const currentScrollY = e.currentTarget.scrollTop;
        const diff = currentScrollY - lastScrollY.current;

        // Hide top and bottom bars when scrolling
        if (Math.abs(diff) > 5) {
            setIsHeaderVisible(false);
            closeSidebars();
        }
        lastScrollY.current = currentScrollY;
    };

    const handleContentClick = () => {
        setIsHeaderVisible(prev => {
            if (prev) {
                // When hiding the UI, ensure dropdowns are reset
                closeSidebars();
            }
            return !prev;
        });
    };

    const requestMobileFullscreen = () => {
        if (isNativeMobile() || fullscreenAttemptedRef.current || window.innerWidth >= 768 || document.fullscreenElement) return;

        fullscreenAttemptedRef.current = true;
        const element = readerRootRef.current as FullscreenElement | null;

        if (element?.requestFullscreen) {
            element.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
            return;
        }

        const webkitRequestFullscreen = element?.webkitRequestFullscreen;
        if (webkitRequestFullscreen) {
            Promise.resolve(webkitRequestFullscreen.call(element)).catch(() => undefined);
        }
    };

    const closeSidebars = () => {
        setShowChapters(false);
        setShowDetails(false);
        setShowSettings(false);
    };

    return (
        <div
            ref={readerRootRef}
            className={`fixed inset-0 ${isNativeMobile() ? '' : 'top-8'} z-[130] flex items-center justify-center bg-black/95 backdrop-blur-md transition-all duration-300`}
            onPointerDown={requestMobileFullscreen}
        >
            <div className="w-full h-full flex flex-col bg-[#0a0a0a] relative overflow-hidden">
                {/* Header */}
                <ReaderHeader
                    mangaTitle={getDisplayTitle(manga as unknown as Record<string, unknown>, language)}
                    mangaImage={manga.images.jpg.large_image_url}
                    currentChapter={currentChapter}
                    zoomLevel={zoomLevel}
                    isVisible={isHeaderVisible}
                    isSettingsOpen={showSettings}
                    onZoomIn={onZoomIn}
                    onZoomOut={onZoomOut}
                    onToggleSettings={() => {
                        setShowChapters(false);
                        setShowSettings((prev) => !prev);
                    }}
                    onClose={onClose}
                />

                {/* Mihon-style Reading Settings Sheet */}
                {showSettings && (
                    <div
                        className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs"
                        onClick={() => setShowSettings(false)}
                    >
                        <div
                            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border-t sm:border border-white/10 bg-[#141417] px-5 pt-5 pb-7 sm:p-6 text-white shadow-2xl"
                            style={{ paddingBottom: 'calc(1.75rem + env(safe-area-inset-bottom, 0px))' }}
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center justify-between mb-5">
                                <h2 className="text-base font-bold text-white">Reading settings</h2>
                                <button
                                    type="button"
                                    onClick={() => setShowSettings(false)}
                                    aria-label="Close reading settings"
                                    className="grid h-8 w-8 place-items-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>

                            <div className="space-y-5">
                                <div>
                                    <p className="text-sm font-semibold text-zinc-300 mb-3">Reading mode</p>
                                    <div className="flex flex-wrap gap-2">
                                        {READING_MODE_OPTIONS.map((opt) => {
                                            const active = readingMode === opt.id;
                                            return (
                                                <button
                                                    key={opt.id}
                                                    type="button"
                                                    onClick={() => handleSelectReadingMode(opt.id)}
                                                    className={`rounded-xl px-3.5 py-2 text-[13px] font-semibold transition-colors cursor-pointer ${
                                                        active
                                                            ? 'bg-yorumi-manga/25 text-white border border-yorumi-manga/70'
                                                            : 'bg-white/[0.04] text-zinc-300 border border-white/15 hover:bg-white/[0.08] hover:text-white'
                                                    }`}
                                                >
                                                    {opt.label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>

                                <div className="sm:hidden pt-1 border-t border-white/10">
                                    <div className="flex items-center justify-between pt-4">
                                        <span className="text-sm font-semibold text-zinc-300">Zoom</span>
                                        <div className="flex items-center gap-1 bg-white/5 rounded-full p-1 border border-white/10">
                                            <button
                                                type="button"
                                                onClick={onZoomOut}
                                                className="p-1.5 hover:bg-white/10 rounded-full text-gray-300 hover:text-white transition-colors"
                                                aria-label="Zoom out"
                                            >
                                                <ZoomOut className="w-4 h-4" />
                                            </button>
                                            <span className="text-xs font-mono font-bold w-12 text-center text-gray-200">{zoomLevel}%</span>
                                            <button
                                                type="button"
                                                onClick={onZoomIn}
                                                className="p-1.5 hover:bg-white/10 rounded-full text-gray-300 hover:text-white transition-colors"
                                                aria-label="Zoom in"
                                            >
                                                <ZoomIn className="w-4 h-4" />
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Main Layout */}
                <div className="flex-1 flex min-h-0 relative overflow-hidden">
                    {/* Mobile Backdrop */}
                    {(showChapters || showDetails) && (
                        <div
                            className="absolute inset-0 bg-black/80 backdrop-blur-sm z-30 md:hidden"
                            onClick={closeSidebars}
                        />
                    )}

                    {/* ChapterList has been replaced by the dropdown in ReaderFooter */}

                    {/* Page Viewer */}
                    <PageViewer
                        pages={pages}
                        chapters={chapters}
                        currentChapter={currentChapter}
                        prevChapter={prevChapter}
                        nextChapter={nextChapter}
                        readingMode={readingMode}
                        zoomLevel={zoomLevel}
                        pageIndex={pageIndex}
                        isLoading={pagesLoading}
                        isHeaderVisible={isHeaderVisible}
                        restoreTarget={restoreTarget}
                        onRestoreComplete={() => {
                            isRestoringRef.current = false;
                            setRestoreTarget(null);
                        }}
                        onPositionChange={handlePositionChange}
                        onScroll={handleScroll}
                        onContentClick={handleContentClick}
                        onLoadChapter={onLoadChapter}
                        onActiveChapterChange={(chapter) => {
                            silentChapterUrlRef.current = chapter.url;
                            onActiveChapterChange?.(chapter);
                        }}
                        onFetchChapterPages={onFetchChapterPages}
                        onPageChange={(nextIdx) => {
                            setPageIndex((prev) => (prev === nextIdx ? prev : nextIdx));
                            if (!isRestoringRef.current) {
                                handlePositionChange({
                                    pageIndex: nextIdx,
                                    totalPages: pages.length,
                                    scrollRatio: readingMode.startsWith('paged') ? 0 : latestPositionRef.current.scrollRatio,
                                });
                            }
                        }}
                        onPageLongPress={(page) => {
                            const seriesTitle = getDisplayTitle(manga as unknown as Record<string, unknown>, language) || 'Manga';
                            const chLabel = currentChapter?.title || 'Chapter';
                            setLongPressedPage({
                                imageUrl: page.imageUrl,
                                pageLabel: `${seriesTitle} - ${chLabel} - Page ${page.pageNumber}`,
                            });
                        }}
                    />

                    {/* Manga Info Sidebar */}
                    <MangaInfoSidebar
                        manga={manga}
                        showDetails={showDetails}
                        isHeaderVisible={isHeaderVisible}
                        onClose={onClose}
                    />
                </div>
                {/* Footer Overlay */}
                <ReaderFooter
                    chapters={chapters}
                    currentChapter={currentChapter}
                    prevChapter={prevChapter}
                    nextChapter={nextChapter}
                    isVisible={isHeaderVisible}
                    showChapters={showChapters}
                    readChapters={readChapters}
                    onLoadChapter={onLoadChapter}
                    onToggleChapters={() => setShowChapters(!showChapters)}
                />

                {longPressedPage && (
                    <ImageActionSheet
                        imageUrl={longPressedPage.imageUrl}
                        pageLabel={longPressedPage.pageLabel}
                        onClose={() => setLongPressedPage(null)}
                        onNotice={showImageToast}
                    />
                )}

                {imageToast && (
                    <div
                        className={`pointer-events-none fixed left-1/2 -translate-x-1/2 z-[2147483640] inline-flex items-center gap-2.5 rounded-2xl border px-4 py-2.5 text-[13.5px] font-semibold shadow-2xl backdrop-blur-md whitespace-nowrap ${
                            imageToast.isError
                                ? 'border-red-500/30 bg-red-950/95 text-red-200'
                                : 'border-white/10 bg-[#1c1d22]/95 text-white'
                        }`}
                        style={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom, 0px))' }}
                    >
                        <img
                            src="/yorumi-icon.png"
                            alt=""
                            className="h-5 w-5 rounded-md object-contain shrink-0"
                        />
                        <span>{imageToast.message}</span>
                    </div>
                )}
            </div>
        </div>
    );
}
