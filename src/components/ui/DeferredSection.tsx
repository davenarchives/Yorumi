import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const heights = new Map<string, number>();

// Keep a measured slot on return so restoring a deep scroll doesn't mount every row.
export default function DeferredSection({ name, children }: { name: string; children: ReactNode }) {
    const slot = useRef<HTMLDivElement>(null);
    const [ready, setReady] = useState(() => !window.IntersectionObserver || window.innerWidth >= 1280);
    const key = name + (window.innerWidth >= 768 ? '-wide' : '-phone');

    useLayoutEffect(() => {
        const el = slot.current;
        if (!el) return;
        if (ready) {
            const resize = new ResizeObserver(([entry]) => {
                if (entry.contentRect.height) heights.set(key, entry.contentRect.height);
            });
            resize.observe(el);
            return () => resize.disconnect();
        }
        const observer = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting) setReady(true);
        }, { rootMargin: '180px 0px' });
        observer.observe(el);
        return () => observer.disconnect();
    }, [ready, key]);

    return (
        <div ref={slot} className="flow-root" style={ready ? undefined : { height: heights.get(key) ?? 320 }}>
            {ready && children}
        </div>
    );
}
