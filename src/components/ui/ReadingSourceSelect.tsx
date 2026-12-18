import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { providers, sourceFailure, sourceLabels, type Format, type Source } from '../../services/readingSources';

export default function ReadingSourceSelect({ kind, selected, active, onChange }: {
    kind: Format; selected: Source; active?: string; onChange: (value: Source) => void;
}) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const id = useId();
    const current = providers[kind].find(s => s === (selected === 'auto' ? active : selected));
    useEffect(() => {
        if (!open) return;
        const closeOutside = (event: PointerEvent) => {
            if (!root.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('pointerdown', closeOutside);
        return () => document.removeEventListener('pointerdown', closeOutside);
    }, [open]);

    return (
        <div ref={root} className="relative ml-auto shrink-0"
            onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
            onKeyDown={event => {
                if (open && event.key === 'Escape') {
                    event.stopPropagation();
                    setOpen(false);
                    trigger.current?.focus();
                }
            }}>
            <button type="button" ref={trigger} aria-label={current ? 'Reading provider, ' + sourceLabels[current] : 'Choose reading provider'} aria-expanded={open} aria-controls={open ? id : undefined}
                onClick={() => setOpen(value => !value)}
                className="group flex h-10 items-center text-xs font-semibold text-white/90">
                <span className="flex h-7 min-w-[76px] items-center justify-center gap-1 rounded-full border border-white/10 bg-white/[0.07] px-2.5 shadow-sm backdrop-blur-xl transition-colors group-hover:bg-white/15">
                    {current ? sourceLabels[current] : 'Choose'}
                    <ChevronDown size={13} className={open ? 'rotate-180' : ''} />
                </span>
            </button>
            {open && <div id={id} role="group" aria-label="Reading source"
                className="absolute right-0 top-full z-40 w-28 rounded-2xl border border-white/15 bg-neutral-900/70 p-1 shadow-xl backdrop-blur-xl backdrop-saturate-50">
                {providers[kind].map(source => (
                    <button type="button" key={source} aria-pressed={source === current}
                        className={'flex min-h-9 w-full items-center justify-center rounded-xl px-2 text-xs font-semibold ' +
                            (source === current ? 'bg-white/[0.12] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]' : 'text-white/85 hover:bg-white/10')}
                        onClick={() => {
                            setOpen(false);
                            trigger.current?.focus();
                            onChange(source);
                        }}>
                        {sourceLabels[source]}
                    </button>
                ))}
            </div>}
        </div>
    );
}

export function ReadingSourceError({ selected }: { selected: Source }) {
    if (selected === 'auto') return null;
    return (
        <p role="status" className="mb-3 text-sm text-white/70">
            {sourceFailure(selected) || `No matching chapters on ${sourceLabels[selected]}.`} Try another provider.
        </p>
    );
}
