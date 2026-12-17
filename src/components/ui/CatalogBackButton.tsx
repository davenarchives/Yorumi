import { ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export default function CatalogBackButton({ fallback = '/' }: { fallback?: string }) {
    const navigate = useNavigate();
    return (
        <button
            type="button"
            aria-label="Go back"
            title="Go back"
            className="fixed md:absolute left-3 md:left-8 z-40 grid h-10 w-10 place-items-center rounded-full bg-black/40 text-white hover:bg-black/60 active:scale-95"
            style={{ top: 'calc(var(--yorumi-mode-banner-height, max(env(safe-area-inset-top, 0px), 16px)) + 0.5rem)' }}
            onClick={() => {
                if (window.history.state?.idx > 0) navigate(-1);
                else navigate(fallback, { replace: true });
            }}
        >
            <ArrowLeft className="h-5 w-5" />
        </button>
    );
}
