import { setNavigationBarColor } from '../../../platform/tauri/android';
import { useSheetDismiss } from '../../../hooks/useSheetDismiss';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, Volume2, type LucideIcon } from 'lucide-react';

type Action = { label: string; icon: LucideIcon; run: () => void };
type Setting = {
    label: string;
    value: string;
    options: { label: string; select: () => void; selected: boolean }[];
    icon?: LucideIcon;
    footer?: ReactNode;
};
type Props = {
    actions: Action[];
    settings: Setting[];
    toggles: { label: string; enabled: boolean; toggle: () => void }[];
    volume: number;
    setVolume: (value: number) => void;
    close: () => void;
    initialView?: string;
};

export default function MobilePlayerSettings({ actions, settings, toggles, volume, setVolume, close, initialView = '' }: Props) {
    const [view, setView] = useState(initialView);
    const { sheetRef, listRef } = useSheetDismiss(close, true, view);
    const current = settings.find(item => item.label === view);
    useEffect(() => {
        setNavigationBarColor('#121318');
        return () => setNavigationBarColor('#000000');
    }, []);
    useEffect(() => {
        const back = (event: Event) => {
            if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
            event.stopImmediatePropagation();
            if (view && !(initialView && view === initialView)) setView('');
            else close();
        };
        window.addEventListener('yorumi-native-back', back, true);
        window.addEventListener('keydown', back, true);
        return () => {
            window.removeEventListener('yorumi-native-back', back, true);
            window.removeEventListener('keydown', back, true);
        };
    }, [close, initialView, view]);

    return createPortal(
        <div className="yorumi-settings-backdrop fixed inset-0 z-[2147483647] flex items-end justify-center text-white"
            data-player-interactive="true"
            onPointerDown={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) close(); }}>
            <section ref={sheetRef} role="dialog" aria-modal="true" aria-label="Player settings"
                className="yorumi-settings-sheet flex w-full flex-col overflow-hidden rounded-t-[26px] border-t border-white/10 bg-[#121318] px-4">
                <div className="touch-none shrink-0 select-none pb-3 pt-2.5">
                    <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-white/30" />
                    <div className="flex items-center gap-2 pl-1">
                        {current && (
                            <button
                                aria-label={initialView && view === initialView ? 'Close settings' : 'Back to settings'}
                                onClick={() => (initialView && view === initialView ? close() : setView(''))}
                                className="p-2"
                            >
                                <ChevronLeft size={20} />
                            </button>
                        )}
                        <h2 className="flex-1 text-lg font-bold">{current?.label || 'Settings'}</h2>
                    </div>
                </div>
                <div ref={listRef} key={view} className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain border-t border-white/10 pt-3 pb-2">
                    {current ? (
                        <div className="space-y-4">
                            <div>
                                {current.options.map((option, i) => (
                                    <button key={i} aria-pressed={option.selected} className="flex min-h-12 w-full items-center justify-between rounded-2xl px-4 text-left font-semibold aria-pressed:bg-white/10"
                                        onClick={() => {
                                            option.select();
                                            if (!current.footer) setView('');
                                        }}>
                                        {option.label}{option.selected && <Check size={18} />}
                                    </button>
                                ))}
                            </div>
                            {current.footer && (
                                <div className="border-t border-white/10 pt-4 px-2 pb-2">
                                    {current.footer}
                                </div>
                            )}
                        </div>
                    ) : <>
                        <div className="mb-2 flex gap-2">
                            {actions.map(({ label, icon: Icon, run }) => (
                                <button key={label} className="flex flex-1 flex-col items-center gap-2 rounded-2xl bg-white/[0.08] py-3 text-sm font-semibold active:bg-white/20"
                                    onClick={() => { close(); run(); }}><Icon size={22} />{label}</button>
                            ))}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            {settings.map(({ label, value, options, icon: Icon }) => (
                                <button key={label} disabled={!options.length} onClick={() => setView(label)}
                                    className={Icon ? 'col-span-2 flex min-h-12 items-center gap-3 px-2 font-semibold' : 'flex min-w-0 flex-col gap-1 rounded-2xl bg-white/10 px-3 py-3 text-left active:bg-white/20 disabled:opacity-60'}>
                                    {Icon && <Icon size={20} />}
                                    <span className={Icon ? 'flex-1 text-left' : 'text-xs font-semibold text-white/60'}>{label}</span>
                                    <span className={Icon ? 'text-white/65' : 'w-full truncate text-base font-bold'}>{value}</span>
                                    {Icon && <ChevronRight size={16} />}
                                </button>
                            ))}
                        </div>
                        <label className="flex min-h-12 items-center gap-3 px-2 font-semibold">
                            <Volume2 size={20} />Volume
                            <input className="ml-auto w-1/2 accent-white" type="range" min={0} max={1} step={0.05}
                                value={volume} onChange={e => setVolume(Number(e.target.value))} />
                        </label>
                        {toggles.map(({ label, enabled, toggle }) => (
                            <button key={label} role="switch" aria-checked={enabled} onClick={toggle}
                                className="flex min-h-12 w-full items-center justify-between px-2 font-semibold">
                                {label}<span className={enabled ? 'text-white' : 'text-white/55'}>{enabled ? 'On' : 'Off'}</span>
                            </button>
                        ))}
                    </>}
                </div>
            </section>
        </div>, document.body,
    );
}
