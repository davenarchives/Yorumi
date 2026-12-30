import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';

interface UseLongPressOptions {
    delayMs?: number;
    moveTolerancePx?: number;
    disabled?: boolean;
}

/**
 * Clean touch long-press + desktop context-menu gesture hook.
 * Never interferes with scrolling, horizontal swipes, pinch-zoom, or normal taps.
 */
export function useLongPress(
    onLongPress: () => void,
    { delayMs = 380, moveTolerancePx = 10, disabled = false }: UseLongPressOptions = {},
) {
    const timerRef = useRef<number | null>(null);
    const originRef = useRef<{ x: number; y: number } | null>(null);
    const triggeredRef = useRef(false);
    const callbackRef = useRef(onLongPress);
    useEffect(() => {
        callbackRef.current = onLongPress;
    }, [onLongPress]);

    const clear = useCallback(() => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        originRef.current = null;
    }, []);

    useEffect(() => clear, [clear]);

    const onTouchStart = useCallback((e: React.TouchEvent) => {
        if (disabled) return;
        const target = e.target as HTMLElement | null;
        // Ignore touches starting on interactive nested buttons (e.g. + Watchlist button)
        if (target?.closest('button, a, input, select')) return;
        if (e.touches.length !== 1) {
            clear();
            return;
        }
        const touch = e.touches[0];
        triggeredRef.current = false;
        clear();
        originRef.current = { x: touch.clientX, y: touch.clientY };
        timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            triggeredRef.current = true;
            try {
                navigator.vibrate?.(12);
            } catch {
                // Ignore unsupported vibration API
            }
            callbackRef.current();
        }, delayMs);
    }, [clear, delayMs, disabled]);

    const onTouchMove = useCallback((e: React.TouchEvent) => {
        if (!originRef.current || timerRef.current === null) return;
        if (e.touches.length !== 1) {
            clear();
            return;
        }
        const touch = e.touches[0];
        if (Math.hypot(touch.clientX - originRef.current.x, touch.clientY - originRef.current.y) > moveTolerancePx) {
            clear();
        }
    }, [clear, moveTolerancePx]);

    const onTouchEnd = useCallback(() => {
        clear();
    }, [clear]);

    const onContextMenu = useCallback((e: React.MouseEvent) => {
        if (disabled) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, select')) return;
        e.preventDefault();
        e.stopPropagation();
        if (!triggeredRef.current) {
            callbackRef.current();
        }
    }, [disabled]);

    /** Call at the start of onClick; returns true if the click came from a long-press and should be swallowed. */
    const consumeLongPressClick = useCallback((): boolean => {
        if (triggeredRef.current) {
            triggeredRef.current = false;
            return true;
        }
        return false;
    }, []);

    return {
        handlers: {
            onTouchStart,
            onTouchMove,
            onTouchEnd,
            onTouchCancel: onTouchEnd,
            onContextMenu,
        },
        consumeLongPressClick,
    };
}
