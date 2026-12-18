import { ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';

type Props = { fallback?: string; onBack?: () => void; children?: ReactNode };

export default function CatalogBackButton({ fallback = '/', onBack, children }: Props) {
    const navigate = useNavigate();
    return (
        <div className={`yorumi-mobile-catalog-header fixed left-4 right-28 z-[150] flex h-9 items-center gap-2 text-white/95 drop-shadow-[0_2px_8px_rgba(0,0,0,0.85)] ${
            children ? 'md:static md:mb-8 md:gap-4' : 'md:absolute md:left-8 md:right-auto'
        }`}>
            <button
                type="button"
                aria-label="Go back"
                title="Go back"
                className="grid h-9 w-9 shrink-0 place-items-center active:scale-90"
                onClick={onBack ?? (() => {
                    if (window.history.state?.idx > 0) navigate(-1);
                    else navigate(fallback, { replace: true });
                })}
            >
                <ArrowLeft className="h-5 w-5" />
            </button>
            {children && <h1 className="truncate text-[clamp(14px,4.5vw,18px)] font-bold tracking-tight md:text-2xl">{children}</h1>}
        </div>
    );
}
