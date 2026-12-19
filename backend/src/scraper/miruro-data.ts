// Shared by Node and the native WebView. Keep transport and proxy URLs out of this module.
const origin = 'https://miruro.cx';
type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const rows = (v: unknown): Row[] => Array.isArray(v) ? v.filter(record) : [];
const https = (value: unknown) => {
    if (typeof value !== 'string' || !value.startsWith('https://')) return '';
    try {
        const u = new URL(value);
        return u.username || u.password || u.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)
            || /\.(localhost|local|internal)$/i.test(u.hostname) ? '' : u.href;
    } catch { return ''; }
};

// SvelteKit streams a table of indexed values per line. Resolve deferred values
// against their own tables. Bound recursion and reuse shared nodes.
function unpack(table: unknown[], chunks: Map<number, unknown[]>, depth = 0): unknown {
    const seen = new Map<number, unknown>();
    function read(i: unknown, level: number): unknown {
        if (typeof i !== 'number' || i < 0 || level > 24) return;
        if (seen.has(i)) return seen.get(i);
        const v = table[i];
        seen.set(i, undefined);
        let result: unknown = v;
        if (Array.isArray(v)) {
            if (v[0] === 'Promise') {
                const id = Number(read(v[1], level + 1));
                const chunk = chunks.get(id);
                // Each deferred payload is consumed once, even for cyclic input.
                chunks.delete(id);
                result = chunk && unpack(chunk, chunks, level + 1);
            } else result = v.map(ref => read(ref, level + 1));
        } else if (record(v)) {
            result = Object.fromEntries(Object.entries(v).map(([k, ref]) => [k, read(ref, level + 1)]));
        }
        seen.set(i, result);
        return result;
    }
    return read(0, depth);
}

export type MiruroTrack = {
    audio: 'sub' | 'dub';
    url: string;
    referer: string;
    subtitles: { lang: string; url: string }[];
};

function tracksFor(page: Row, id: number, episode: number): MiruroTrack[] {
    const data = page.sourcesData;
    if (!record(page.media) || Number(page.media.id) !== id || !record(data)
        || Number(data.episodeNumber ?? page.episodeNumber) !== episode
        || (page.episodeNumber != null && Number(page.episodeNumber) !== episode)) return [];
    const result: MiruroTrack[] = [];
    const order = Array.isArray(data.providerOrder) ? data.providerOrder : [];
    const rank = (p: Row) => order.includes(p.provider) ? order.indexOf(p.provider) : order.length;
    for (const key of ['ssub', 'sub', 'dub']) {
        const audio = key === 'dub' ? 'dub' : 'sub';
        if (result.some(t => t.audio === audio)) continue;
        const track = rows(data.tracks).find(t => t.track === key);
        providers: for (const provider of rows(track?.providers).sort((a,b) => rank(a) - rank(b))) {
            for (const server of rows(provider.servers)) {
                const headers = record(server.headers) ? server.headers : {};
                const referer = https(headers.Referer ?? headers.referer ?? headers.Origin) || origin + '/';
                const stream = rows(server.streams).find(s => s.format === 'hls' && https(s.url));
                if (!stream) continue;
                const subtitles = rows(provider.subtitles).flatMap(s => {
                    const url = https(s.file);
                    return url ? [{ lang: String(s.language || s.label || 'English'), url }] : [];
                });
                result.push({ audio, url: https(stream.url), referer, subtitles });
                break providers;
            }
        }
    }
    return result;
}

export async function resolveMiruro(id: number, episode: number, title: string,
    request: (url: string) => Promise<string>): Promise<MiruroTrack[]> {
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(episode) || episode <= 0) return [];
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'anime';
    let path = '/watch/' + id + '/' + slug;
    for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await request(origin + path + '/__data.json?ep=' + episode);
        if (!raw.trimStart().startsWith('{')) return [];
        const [root, ...rest] = rows(raw.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)));
        if (root?.type === 'redirect' && typeof root.location === 'string') {
            const next = new URL(root.location, origin);
            if (next.origin !== origin || !next.pathname.startsWith('/watch/' + id + '/')
                || !/^\/watch\/\d+\/[\w-]+$/.test(next.pathname) || next.pathname === path) return [];
            path = next.pathname;
            continue;
        }
        const chunks = new Map<number, unknown[]>();
        for (const part of rest) {
            if (part.type === 'chunk' && Array.isArray(part.data)) chunks.set(Number(part.id), part.data);
        }
        for (const node of rows(root?.nodes)) {
            if (!Array.isArray(node.data)) continue;
            if (!record(node.data[0]) || !('sourcesData' in node.data[0])) continue;
            const page = unpack(node.data, chunks);
            if (record(page) && page.sourcesData) return tracksFor(page, id, episode);
        }
        break;
    }
    return [];
}
