import { getText } from '../nativeHttp';
import type { LNChapter, LNChapterContent } from '../../types/ln';
import { detectNovelEdition, normalizeNovelTitle } from '../../utils/novelIdentity';

const origin = 'https://www.baka-tsuki.org';
const project = origin + '/project/';
const pageUrl = (page: string) => project + 'index.php?title=' + encodeURIComponent(page);
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const safeTitle = (part: string) => /^[\p{L}\p{N}_.,!()'’~&+-]{1,180}$/u.test(part);
const lists = new Map<string, { time: number; chapters: LNChapter[] }>();
const pending = new Map<string, Promise<LNChapter[]>>();

export async function findBaka(titles: string[]) {
    if (detectNovelEdition(titles.join(' ')) === 'web-novel') return null;
    const candidates = [...new Set(titles.map(name => name.trim().replace(/\s+/g, '_')).filter(safeTitle))].slice(0, 5);
    if (!candidates.length) return null;
    const params = new URLSearchParams({ action: 'query', format: 'json', titles: candidates.join('|') });
    const result: { query?: { pages?: Record<string, { pageid?: number; title: string; ns: number }> } } =
        JSON.parse(await getText(project + 'api.php?' + params));
    const pages = Object.values(result.query?.pages || {});
    for (const name of candidates) {
        const match = pages.find(page => page.pageid && page.ns === 0 &&
            normalizeNovelTitle(page.title) === normalizeNovelTitle(name) && page.title.replaceAll(' ', '_') === name);
        if (match) return 'bt:' + name;
    }
    return null;
}

export function parseBakaChapters(series: string, html: string) {
    const seen = new Set<string>();
    const chapters: LNChapter[] = [];
    for (const link of parse(html).querySelectorAll('.mw-parser-output li a[href]:not(.new)')) {
        const url = new URL(link.getAttribute('href') || '', project);
        if (url.origin !== origin || url.pathname !== '/project/index.php' || url.searchParams.has('action')) continue;
        const title = url.searchParams.get('title')?.replaceAll(' ', '_');
        if (!title?.startsWith(series + ':')) continue;
        const part = title.slice(series.length + 1);
        const volume = part.match(/^Volume_?(\d+(?:\.\d+)?)_(?:Chapter|Prologue|Epilogue|Afterword|Interlude|Part|Story)/i);
        if (!volume || !safeTitle(part) || seen.has(part)) continue;
        seen.add(part);
        chapters.push({ id: 'bt:' + series + '/' + part, number: chapters.length + 1,
            title: 'Vol. ' + volume[1] + ' · ' + (link.textContent?.trim() || part.replaceAll('_', ' ')),
            url: pageUrl(title) });
    }
    return chapters;
}

export async function bakaDetails(id: string, refresh = false) {
    const series = id.slice(3);
    if (!safeTitle(series)) throw Error('Invalid Baka-Tsuki title');
    const cached = lists.get(series);
    let chapters = cached?.chapters;
    if (!cached || refresh || Date.now() - cached.time > 15 * 60000) {
        const task = pending.get(series) ?? getText(pageUrl(series))
            .then(html => parseBakaChapters(series, html))
            .finally(() => pending.delete(series));
        pending.set(series, task);
        chapters = await task;
        if (chapters.length) {
            if (lists.size >= 32) lists.delete(lists.keys().next().value!);
            lists.set(series, { time: Date.now(), chapters });
        }
    }
    return { id, source: 'Baka-Tsuki', title: series.replaceAll('_', ' '), chapters: chapters || [] };
}

export async function bakaContent(id: string): Promise<LNChapterContent> {
    const novelId = id.split('/')[0];
    const { chapters } = await bakaDetails(novelId);
    const index = chapters.findIndex(chapter => chapter.id === id);
    const chapter = chapters[index];
    if (!chapter) throw Error('Chapter not listed for this project');
    const body = parse(await getText(chapter.url)).querySelector('.mw-parser-output');
    body?.querySelectorAll('sup.reference, .mw-editsection, script, style').forEach(el => el.remove());
    const lines = [...body?.querySelectorAll(':scope > p, :scope > blockquote > p') || []]
        .map(node => node.textContent?.trim()).filter(Boolean);
    if (lines.join('').length < 100) throw Error('No readable text on Baka-Tsuki');
    const content = lines.map(line => {
        const p = document.createElement('p');
        p.textContent = line || '';
        return p.outerHTML;
    }).join('\n');
    return { id, novelId, title: chapter.title, chapterNumber: chapter.number, content,
        prevChapterId: chapters[index - 1]?.id, nextChapterId: chapters[index + 1]?.id };
}
