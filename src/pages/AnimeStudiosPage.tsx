import { useEffect, useState } from 'react';
import { ChevronRight, Heart, Search, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import CatalogBackButton from '../components/ui/CatalogBackButton';
import { getStudioDirectory, type StudioEntry } from '../platform/sources/anilistAnime';

type Directory = { rows: StudioEntry[]; page: number; more: boolean; expires: number };
// Restore already loaded pages synchronously so the router can restore the scroll offset.
const recent = new Map<string, Directory>();

function initialDirectory(term: string): Directory {
    const saved = recent.get(term);
    if (saved && saved.expires > Date.now()) return saved;
    return { rows: [], page: 0, more: true, expires: 0 };
}

function StudioResults({ term }: { term: string }) {
    const [directory, setDirectory] = useState(() => initialDirectory(term));
    const [request, setRequest] = useState(directory.page ? 0 : 1);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!request) return;
        let active = true;
        getStudioDirectory(term, request).then(({ studios, hasNextPage }) => {
            if (!active) return;
            const rows = new Map(directory.rows.map(studio => [studio.id, studio]));
            for (const studio of studios) rows.set(studio.id, studio);
            const next = { rows: [...rows.values()], page: request, more: hasNextPage, expires: Date.now() + 600_000 };
            recent.set(term, next);
            if (recent.size > 12) recent.delete(recent.keys().next().value!);
            setDirectory(next);
            setRequest(0);
        }).catch(() => {
            if (!active) return;
            setFailed(true);
            setRequest(0);
        });
        return () => { active = false; };
    }, [term, request, directory]);

    return (
        <div aria-busy={Boolean(request)}>
            <h2 className="mb-4 text-lg font-bold">{term ? 'Search results' : 'Popular studios'}</h2>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {directory.rows.map(studio => (
                    <li key={studio.id}>
                        <Link to={`/anime/studio/${encodeURIComponent(studio.name)}?id=${studio.id}`}
                            className="group flex h-full items-center gap-3 rounded-2xl bg-white/[0.06] p-4 hover:bg-white/10 active:bg-white/15">
                            <span aria-hidden="true" className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-sky-400/10 text-xl font-bold text-sky-300">
                                {Array.from(studio.name)[0].toUpperCase()}
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="block break-words font-bold">{studio.name}</span>
                                <span className="mt-1 flex items-center gap-1 text-xs text-white/60">
                                    <Heart className="h-3 w-3" /> {studio.favourites.toLocaleString()} favorites
                                </span>
                            </span>
                            <ChevronRight className="h-4 w-4 shrink-0 text-white/60 group-hover:text-white" />
                        </Link>
                    </li>
                ))}
            </ul>
            <div className="mt-6 text-center text-sm text-white/70" role="status">
                {request ? 'Loading studios…' : failed ? 'Could not load studios.' :
                    !directory.rows.length && !directory.more ? 'No animation studios found. Try a different name.' : null}
                {!request && directory.more && (
                    <button type="button" className="mx-auto mt-3 block rounded-full bg-white/10 px-6 py-3 font-semibold text-white hover:bg-white/15"
                        onClick={() => { setFailed(false); setRequest(directory.page + 1); }}>
                        {failed ? 'Retry' : 'Load more studios'}
                    </button>
                )}
            </div>
        </div>
    );
}

export default function AnimeStudiosPage() {
    const [params, setParams] = useSearchParams();
    const term = params.get('q') || '';
    const [input, setInput] = useState(term);
    useEffect(() => {
        const next = input.trim();
        if (term === next) return;
        const timer = window.setTimeout(() => setParams(next ? { q: next } : {}, { replace: true }), next ? 300 : 0);
        return () => window.clearTimeout(timer);
    }, [input, term, setParams]);

    return (
        <div className="relative mx-auto min-h-screen max-w-[1440px] px-4 pt-24 pb-32 text-white md:px-10">
            <CatalogBackButton />
            <h1 className="mb-5 text-3xl font-extrabold tracking-tight">Studios</h1>
            <div className="mb-7 flex max-w-xl items-center gap-3 rounded-full bg-white/[0.08] px-4 focus-within:ring-1 focus-within:ring-sky-400">
                <Search className="h-5 w-5 text-white/60" />
                <input value={input} onChange={e => setInput(e.target.value)} aria-label="Search studios"
                    placeholder="Search studios" enterKeyHint="search" className="h-12 min-w-0 flex-1 bg-transparent outline-none" />
                {input && <button type="button" onClick={() => setInput('')} aria-label="Clear search" className="p-2"><X className="h-4 w-4" /></button>}
            </div>
            <StudioResults key={term} term={term} />
        </div>
    );
}
