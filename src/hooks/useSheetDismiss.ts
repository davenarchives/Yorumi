import { useEffect, useRef } from 'react';

export function useSheetDismiss(onClose: () => void, isOpen: boolean, contentKey?: string | number) {
    const sheetRef = useRef<HTMLElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);
    useEffect(() => { closeRef.current = onClose; }, [onClose]);

    useEffect(() => {
        const sheet = sheetRef.current;
        const list = listRef.current;
        if (!sheet || !list || !isOpen) return;
        let start: { y: number; x: number; time: number } | null = null;
        let offset = 0;
        let closing = false;
        let timer = 0;
        const begin = (x: number, y: number) => {
            if (closing || window.innerWidth >= 768) return;
            start = { x, y, time: performance.now() };
            offset = 0;
        };
        const move = (x: number, y: number, event: Event) => {
            if (!start) return;
            const dy = y - start.y;
            if (!offset && Math.max(Math.abs(dy), Math.abs(x - start.x)) < 5) return;
            if (!offset && (dy <= 0 || Math.abs(x - start.x) > dy)) {
                start = null;
                return;
            }
            if (event.cancelable) event.preventDefault();
            offset = Math.max(0, dy);
            sheet.style.transition = 'none';
            sheet.style.transform = `translate3d(0,${offset}px,0)`;
        };
        const end = (cancelled: boolean) => {
            if (!start) return;
            const velocity = offset / Math.max(1, performance.now() - start.time);
            start = null;
            closing = !cancelled && (offset > Math.min(110, sheet.clientHeight * 0.25) || (offset > 28 && velocity > 0.55));
            sheet.style.transition = 'transform 200ms cubic-bezier(0.22,1,0.36,1)';
            sheet.style.transform = closing ? 'translate3d(0,100%,0)' : '';
            if (closing) timer = window.setTimeout(() => closeRef.current(), 200);
        };
        const touchStart = (event: TouchEvent) => {
            if (event.target instanceof Element && event.target.closest('input[type=range]')) return;
            if (event.touches.length !== 1) return end(true);
            if (list.contains(event.target as Node) && list.scrollTop > 0) return;
            begin(event.touches[0].clientX, event.touches[0].clientY);
        };
        const touchMove = (event: TouchEvent) => {
            if (event.touches.length === 1 && event.cancelable) move(event.touches[0].clientX, event.touches[0].clientY, event);
        };
        const finish = () => end(false);
        const cancel = () => end(true);
        const pointerStart = (event: PointerEvent) => {
            if (event.target instanceof Element && event.target.closest('button')) return;
            if (event.pointerType === 'touch' || list.contains(event.target as Node)) return;
            begin(event.clientX, event.clientY);
            if (start) sheet.setPointerCapture(event.pointerId);
        };
        const pointerMove = (event: PointerEvent) => {
            if (event.pointerType !== 'touch') move(event.clientX, event.clientY, event);
        };
        const pointerEnd = (event: PointerEvent) => {
            if (event.pointerType !== 'touch') end(event.type === 'pointercancel');
        };
        const listeners = new AbortController();
        const signal = listeners.signal;
        sheet.addEventListener('touchstart', touchStart, { signal, passive: true });
        sheet.addEventListener('touchmove', touchMove, { signal, passive: false });
        sheet.addEventListener('touchend', finish, { signal });
        sheet.addEventListener('touchcancel', cancel, { signal });
        sheet.addEventListener('pointerdown', pointerStart, { signal });
        sheet.addEventListener('pointermove', pointerMove, { signal });
        sheet.addEventListener('pointerup', pointerEnd, { signal });
        sheet.addEventListener('pointercancel', pointerEnd, { signal });
        return () => {
            listeners.abort();
            window.clearTimeout(timer);
            sheet.style.transform = '';
            sheet.style.transition = '';
        };
    }, [isOpen, contentKey]);

    return { sheetRef, listRef };
}
