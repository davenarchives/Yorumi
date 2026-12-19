import { invoke } from '@tauri-apps/api/core';
import type { MangaChapter } from '../../types/manga';
import type { LNChapterContent } from '../../types/ln';
import { novelBaseTitle, detectNovelEdition } from '../../utils/novelIdentity';
import { seriesTitle } from '../../utils/seriesIdentity';

type NativeSource = 'comizy' | 'dex' | 'buddy';
type Hit = { id: string; name: string; url: string };
type Entry = Hit & { updated_at?: string };
type Feed = { data: { chapters: Entry[] } };
type NativeChapter = { title: string; content?: string; pages?: { url: string }[]; prev?: string; next?: string };
const request = <T>(source: NativeSource, operation: 'search' | 'chapters' | 'read', key: string, offset = 0) =>
    invoke<T>('reading_source', { source, operation, key, offset });

const numberOf = (title: string) => Number.parseFloat(title.match(/(?:chapter|ch\.?)\s*([\d.]+)/i)?.[1] || '');
const cleanPath = (url: string) => url.replace(/^\/+/, '');
const usable = (url: string) => /^https:\/\/[^/\s]+\//i.test(url);

async function findTitle(source: 'buddy' | 'comizy', titles: string[]) {
    const novel = source === 'buddy';
    const normalize = novel ? novelBaseTitle : seriesTitle;
    const names = new Set(titles.map(normalize).filter(Boolean));
    for (const q of [...new Set(titles.filter(Boolean))].slice(0, 2)) {
        const results = await request<Hit[]>(source, 'search', q.replace(/\s*\((?:light novel|ln|wn|web novel)\)/ig, ''));
        const matches = results.filter(item => names.has(normalize(item.name)));
        const edition = detectNovelEdition(titles.join(' '));
        const match = novel
            ? matches.find(item => detectNovelEdition(item.name) === (edition === 'unknown' ? 'light-novel' : edition))
                || matches.find(item => detectNovelEdition(item.name) === 'unknown')
            : matches[0];
        if (match) return match;
    }
    return null;
}

// Provider titles that differ substantially from both AniList title variants.
const buddyAliases = new Map([
    ['101225', 'Instant Death'],
    ['159977', 'Story About Buying My Classmate Once A Week'],
    ['98610', '86 Eighty Six'],
]);

export async function findBuddy(titles: string[], anilistId?: string) {
    const alias = buddyAliases.get(anilistId || '');
    const match = await findTitle('buddy', alias ? [alias, ...titles] : titles);
    return match ? 'buddy:' + cleanPath(match.url).split('/').pop() : null;
}

export async function buddyDetails(id: string) {
    const slug = id.slice('buddy:'.length);
    const result = await request<Feed>('buddy', 'chapters', slug.split('-')[0]);
    const chapters = result.data.chapters.filter(ch => ch.url.startsWith('/titles/' + slug + '/')).reverse()
        .map((ch, i) => ({
            id: 'buddy:' + cleanPath(ch.url), title: ch.name, number: Number.isFinite(numberOf(ch.name)) ? numberOf(ch.name) : i + 1,
            url: 'https://novelbuddy.me' + ch.url, releaseDate: ch.updated_at?.slice(0, 10),
        }));
    return { chapters, id, source: 'NovelBuddy' };
}

export async function buddyContent(id: string): Promise<LNChapterContent> {
    const path = id.slice('buddy:'.length);
    const slug = path.split('/')[1];
    const chapter = await request<NativeChapter>('buddy', 'read', path);
    const doc = new DOMParser().parseFromString(chapter.content || '', 'text/html');
    const paragraphs = [...doc.querySelectorAll('p')].filter(p => p.textContent?.trim());
    if (!paragraphs.length) throw Error('NovelBuddy returned no readable paragraphs');
    const link = (url?: string) => url?.startsWith('/titles/' + slug + '/') ? 'buddy:' + cleanPath(url) : null;
    return {
        id, novelId: 'buddy:' + slug, title: chapter.title, chapterNumber: numberOf(chapter.title) || 1,
        content: paragraphs.map(p => {
            const safe = document.createElement('p');
            safe.textContent = p.textContent;
            return safe.outerHTML;
        }).join('\n'),
        prevChapterId: link(chapter.prev), nextChapterId: link(chapter.next),
    };
}

export type MangaSourceDetails = { id: string; title: string; chapters: MangaChapter[]; altNames?: string[] };
export async function comizyDetails(titles: string[]): Promise<MangaSourceDetails | null> {
    const match = await findTitle('comizy', titles);
    if (!match) return null;
    const feed = await request<Feed>('comizy', 'chapters', match.id);
    const chapters = feed.data.chapters.filter(ch => ch.url.startsWith(match.url + '/')).map(ch => ({
        id: 'comizy:' + ch.id, title: ch.name, provider: 'comizy', providerId: ch.id,
        url: 'https://comizy.io' + ch.url, uploadDate: ch.updated_at?.slice(0, 10) || '',
    }));
    return { id: 'comizy:' + match.id, title: match.name, chapters };
}

type DexSearch = { data: { id: string; attributes: { title: Record<string, string>; altTitles: Record<string, string>[]; links?: { al?: string } } }[] };
type DexFeed = { total: number; data: { id: string; attributes: {
    chapter: string | null; title: string | null; volume: string | null; pages: number; externalUrl?: string; publishAt: string;
} }[] };
export async function dexDetails(titles: string[], anilist: string): Promise<MangaSourceDetails | null> {
    const names = new Set(titles.map(seriesTitle).filter(Boolean));
    for (const query of [...new Set(titles.filter(Boolean))].slice(0, 2)) {
        const { data } = await request<DexSearch>('dex', 'search', query);
        const match = data.find(row => Boolean(anilist) && row.attributes.links?.al === anilist)
            || data.find(({ attributes: a }) => !a.links?.al &&
                [a.title, ...a.altTitles].some(t => Object.values(t).some(value => names.has(seriesTitle(value)))));
        if (!match) continue;
        const chapters: MangaChapter[] = [];
        const seen = new Set<string>();
        let offset = 0;
        do {
            const feed = await request<DexFeed>('dex', 'chapters', match.id, offset);
            for (const { id, attributes: ch } of feed.data) {
                if (ch.externalUrl || !ch.pages) continue;
                const key = ch.chapter ? [ch.volume, ch.chapter].join(':') : id;
                if (seen.has(key)) continue;
                seen.add(key);
                chapters.push({
                    id: 'dex:' + id, provider: 'dex', providerId: id, volume: ch.volume || undefined,
                    title: ch.chapter ? 'Chapter ' + ch.chapter + (ch.title ? ' - ' + ch.title : '') : ch.title || 'One-shot',
                    url: 'https://mangadex.org/chapter/' + id, uploadDate: ch.publishAt?.slice(0, 10) || '',
                });
            }
            offset += feed.data.length;
            if (!feed.data.length || offset >= feed.total) break;
        } while (offset < 10000);
        if (chapters.length) return { id: 'dex:' + match.id, title: query, chapters };
    }
    return null;
}

export async function nativeMangaPages(url: string) {
    const u = new URL(url);
    let images: string[];
    if (u.hostname === 'comizy.io') {
        const result = await request<NativeChapter>('comizy', 'read', cleanPath(u.pathname));
        images = (result.pages || []).map(p => p.url);
    } else {
        const result = await request<{ baseUrl: string; chapter: { hash: string; data: string[] } }>(
            'dex', 'read', u.pathname.split('/').pop() || '');
        images = result.chapter.data.map(file => result.baseUrl + '/data/' + result.chapter.hash + '/' + file);
    }
    if (!images.length || !images.every(usable)) throw Error('Missing chapter images');
    return images.map((imageUrl, i) => ({ pageNumber: i + 1, imageUrl }));
}
