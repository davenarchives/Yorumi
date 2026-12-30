import { useEffect, useRef, useState } from 'react';
import { Crop, Download, Share2, X, Check } from 'lucide-react';
import {
    prefetchMangaImageBlob,
    saveMangaPageImage,
    shareMangaPageImage,
    type NormalizedCropRect,
} from '../../../../platform/mangaImageSaver';

interface ImageActionSheetProps {
    imageUrl: string;
    pageLabel: string;
    onClose: () => void;
    onNotice: (message: string, isError?: boolean) => void;
}

type DragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';

export default function ImageActionSheet({
    imageUrl,
    pageLabel,
    onClose,
    onNotice,
}: ImageActionSheetProps) {
    const [mode, setMode] = useState<'sheet' | 'crop'>('sheet');
    const [crop, setCrop] = useState<NormalizedCropRect>({ x: 0.1, y: 0.14, width: 0.8, height: 0.56 });
    const imgBoxRef = useRef<HTMLDivElement>(null);
    const dragCleanupRef = useRef<(() => void) | null>(null);
    const dragRef = useRef<{
        handle: DragHandle;
        startX: number;
        startY: number;
        startCrop: NormalizedCropRect;
    } | null>(null);

    useEffect(() => () => {
        dragCleanupRef.current?.();
    }, []);

    // Warm the raw image bytes immediately when the sheet opens so Save / Share / Crop feel instantaneous
    useEffect(() => {
        void prefetchMangaImageBlob(imageUrl).catch(() => undefined);
    }, [imageUrl]);

    const handleSaveFull = () => {
        onClose();
        void saveMangaPageImage(imageUrl, pageLabel)
            .then(() => onNotice('Picture saved'))
            .catch((err) => onNotice(err instanceof Error ? err.message : 'Failed to save picture', true));
    };

    const handleShare = () => {
        onClose();
        void shareMangaPageImage(imageUrl, pageLabel).catch((err) => {
            if ((err as Error)?.name !== 'AbortError') {
                onNotice(err instanceof Error ? err.message : 'Failed to share picture', true);
            }
        });
    };

    const handleSaveCrop = () => {
        const finalCrop = { ...crop };
        onClose();
        void saveMangaPageImage(imageUrl, `${pageLabel}_panel`, finalCrop)
            .then(() => onNotice('Picture saved'))
            .catch((err) => onNotice(err instanceof Error ? err.message : 'Failed to save panel', true));
    };

    const startDrag = (handle: DragHandle) => (e: React.PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragRef.current = {
            handle,
            startX: e.clientX,
            startY: e.clientY,
            startCrop: { ...crop },
        };

        const onWindowMove = (ev: PointerEvent) => {
            const drag = dragRef.current;
            const box = imgBoxRef.current?.getBoundingClientRect();
            if (!drag || !box || box.width <= 0 || box.height <= 0) return;

            const dx = (ev.clientX - drag.startX) / box.width;
            const dy = (ev.clientY - drag.startY) / box.height;
            const minSize = 0.08;
            const s = drag.startCrop;
            let { x, y, width, height } = s;

            if (drag.handle === 'move') {
                x = Math.max(0, Math.min(1 - s.width, s.x + dx));
                y = Math.max(0, Math.min(1 - s.height, s.y + dy));
            } else {
                if (drag.handle.includes('w')) {
                    const nextX = Math.max(0, Math.min(s.x + s.width - minSize, s.x + dx));
                    width = s.x + s.width - nextX;
                    x = nextX;
                }
                if (drag.handle.includes('e')) {
                    width = Math.max(minSize, Math.min(1 - s.x, s.width + dx));
                }
                if (drag.handle.includes('n')) {
                    const nextY = Math.max(0, Math.min(s.y + s.height - minSize, s.y + dy));
                    height = s.y + s.height - nextY;
                    y = nextY;
                }
                if (drag.handle.includes('s')) {
                    height = Math.max(minSize, Math.min(1 - s.y, s.height + dy));
                }
            }

            setCrop({ x, y, width, height });
        };

        const onWindowUp = () => {
            dragRef.current = null;
            window.removeEventListener('pointermove', onWindowMove);
            window.removeEventListener('pointerup', onWindowUp);
            window.removeEventListener('pointercancel', onWindowUp);
            dragCleanupRef.current = null;
        };

        dragCleanupRef.current?.();
        dragCleanupRef.current = onWindowUp;

        window.addEventListener('pointermove', onWindowMove, { passive: true });
        window.addEventListener('pointerup', onWindowUp, { passive: true });
        window.addEventListener('pointercancel', onWindowUp, { passive: true });
    };

    if (mode === 'crop') {
        const rightPct = Math.max(0, 100 - (crop.x + crop.width) * 100);
        const bottomPct = Math.max(0, 100 - (crop.y + crop.height) * 100);

        return (
            <div
                className="fixed inset-0 z-[2147483635] flex flex-col bg-black text-white select-none"
                style={{
                    paddingTop: 'max(env(safe-area-inset-top, 0px), 12px)',
                    paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 16px)',
                }}
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
                    <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white active:bg-white/20 cursor-pointer"
                    >
                        <X className="h-4 w-4" />
                        <span>Cancel</span>
                    </button>
                    <span className="text-sm font-bold text-white">Select panel</span>
                    <button
                        type="button"
                        onClick={handleSaveCrop}
                        className="inline-flex items-center gap-1.5 rounded-full bg-yorumi-manga px-4 py-1.5 text-xs font-bold text-white active:opacity-85 cursor-pointer"
                    >
                        <Check className="h-4 w-4" />
                        <span>Save</span>
                    </button>
                </div>

                <div className="flex-1 min-h-0 flex items-center justify-center p-5 overflow-hidden">
                    <div
                        ref={imgBoxRef}
                        className="relative inline-block max-h-full max-w-full touch-none"
                    >
                        <img
                            src={imageUrl}
                            alt="Crop panel"
                            draggable={false}
                            referrerPolicy="no-referrer"
                            className="block max-h-[76vh] max-w-[90vw] object-contain pointer-events-none select-none"
                        />

                        {/* 4-strip clean dark outer mask — keeps the selected panel 100% bright & crystal clear */}
                        <div
                            className="pointer-events-none absolute inset-x-0 top-0 bg-black/65"
                            style={{ height: `${crop.y * 100}%` }}
                        />
                        <div
                            className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/65"
                            style={{ height: `${bottomPct}%` }}
                        />
                        <div
                            className="pointer-events-none absolute left-0 bg-black/65"
                            style={{
                                top: `${crop.y * 100}%`,
                                height: `${crop.height * 100}%`,
                                width: `${crop.x * 100}%`,
                            }}
                        />
                        <div
                            className="pointer-events-none absolute right-0 bg-black/65"
                            style={{
                                top: `${crop.y * 100}%`,
                                height: `${crop.height * 100}%`,
                                width: `${rightPct}%`,
                            }}
                        />

                        {/* Draggable Crop Box */}
                        <div
                            onPointerDown={startDrag('move')}
                            className="absolute border border-white/90 cursor-move touch-none"
                            style={{
                                left: `${crop.x * 100}%`,
                                top: `${crop.y * 100}%`,
                                width: `${crop.width * 100}%`,
                                height: `${crop.height * 100}%`,
                            }}
                        >
                            {/* Subtle 3x3 guide grid */}
                            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                                {Array.from({ length: 9 }).map((_, idx) => (
                                    <div key={idx} className="border border-white/15" />
                                ))}
                            </div>

                            {/* Generous touch-friendly 4-edge drag bars */}
                            <div onPointerDown={startDrag('n')} className="absolute -top-3 inset-x-4 h-6 cursor-ns-resize touch-none" />
                            <div onPointerDown={startDrag('s')} className="absolute -bottom-3 inset-x-4 h-6 cursor-ns-resize touch-none" />
                            <div onPointerDown={startDrag('w')} className="absolute -left-3 inset-y-4 w-6 cursor-ew-resize touch-none" />
                            <div onPointerDown={startDrag('e')} className="absolute -right-3 inset-y-4 w-6 cursor-ew-resize touch-none" />

                            {/* Crisp L-shaped corner brackets with 40x40 touch targets */}
                            {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                                <div
                                    key={corner}
                                    onPointerDown={startDrag(corner)}
                                    className={`absolute h-10 w-10 touch-none ${
                                        corner === 'nw'
                                            ? '-left-3 -top-3 cursor-nwse-resize'
                                            : corner === 'ne'
                                                ? '-right-3 -top-3 cursor-nesw-resize'
                                                : corner === 'sw'
                                                    ? '-left-3 -bottom-3 cursor-nesw-resize'
                                                    : '-right-3 -bottom-3 cursor-nwse-resize'
                                    }`}
                                >
                                    <span
                                        className={`absolute block h-4 w-4 border-white ${
                                            corner === 'nw'
                                                ? 'left-2.5 top-2.5 border-l-[3px] border-t-[3px] rounded-tl-xs'
                                                : corner === 'ne'
                                                    ? 'right-2.5 top-2.5 border-r-[3px] border-t-[3px] rounded-tr-xs'
                                                    : corner === 'sw'
                                                        ? 'left-2.5 bottom-2.5 border-l-[3px] border-b-[3px] rounded-bl-xs'
                                                        : 'right-2.5 bottom-2.5 border-r-[3px] border-b-[3px] rounded-br-xs'
                                        }`}
                                    />
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div
            className="fixed inset-0 z-[2147483635] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs"
            onClick={onClose}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Page image actions"
                onClick={(e) => e.stopPropagation()}
                className="w-full sm:max-w-sm rounded-t-[26px] sm:rounded-2xl border-t sm:border border-white/10 bg-[#141417] text-white shadow-2xl overflow-hidden"
                style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 16px)' }}
            >
                <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-white/20 sm:hidden" />
                <div className="px-5 pt-4 pb-2">
                    <p className="truncate text-xs font-semibold text-zinc-400">{pageLabel}</p>
                </div>

                <div className="divide-y divide-white/[0.06] px-2 pb-2">
                    <button
                        type="button"
                        onClick={handleSaveFull}
                        className="flex w-full items-center gap-3.5 rounded-xl px-4 py-3.5 text-left text-[15px] font-medium text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors cursor-pointer"
                    >
                        <Download className="h-5 w-5 text-yorumi-manga shrink-0" />
                        <span>Save image</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setMode('crop')}
                        className="flex w-full items-center gap-3.5 rounded-xl px-4 py-3.5 text-left text-[15px] font-medium text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors cursor-pointer"
                    >
                        <Crop className="h-5 w-5 text-yorumi-manga shrink-0" />
                        <span>Save selected panel</span>
                    </button>
                    <button
                        type="button"
                        onClick={handleShare}
                        className="flex w-full items-center gap-3.5 rounded-xl px-4 py-3.5 text-left text-[15px] font-medium text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors cursor-pointer"
                    >
                        <Share2 className="h-5 w-5 text-zinc-300 shrink-0" />
                        <span>Share image</span>
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        className="flex w-full items-center justify-center rounded-xl px-4 py-3.5 text-center text-[15px] font-semibold text-zinc-400 hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer"
                    >
                        Cancel
                    </button>
                </div>
            </div>
        </div>
    );
}
