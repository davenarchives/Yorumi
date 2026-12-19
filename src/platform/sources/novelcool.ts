import { invoke } from '@tauri-apps/api/core';
import type { LNChapterContent } from '../../types/ln';
import { detectNovelEdition, novelBaseTitle } from '../../utils/novelIdentity';

const base = 'https://www.novelcool.com';
type Row = { id: string; name: string };
const request = <T>(operation: string, key: string) =>
    invoke<T>('reading_source', { source: 'cool', operation, key, offset: 0 });

// A provider may use a different official title for the same novel.
const aliases = new Map([['omniscient readers viewpoint', 'Omniscient Reader']]);

export async function findCool(titles: string[]) {
    const expected = detectNovelEdition(titles.join(' '));
    const names = titles.flatMap(title => [aliases.get(novelBaseTitle(title)), title])
        .filter((name): name is string => Boolean(name));
    const keys = new Set(names.map(novelBaseTitle).filter(Boolean));
    // Short queries find punctuation variants. Still require the full title and edition to match.
    const shorter = names.map(name => name.split(/:\s+|\s+[-–—]\s+/)[0].trim());
    for (const query of [...new Set([...names.slice(0, 2), ...shorter])].slice(0, 3)) {
        const rows = await request<Row[]>('search', query);
        const match = rows.find(row => {
            const edition = detectNovelEdition(row.id + ' ' + row.name);
            return keys.has(novelBaseTitle(row.name)) &&
                (edition === 'unknown' || edition === (expected === 'unknown' ? 'light-novel' : expected));
        });
        if (match) return 'cool:' + match.id;
    }
    return null;
}

const recent = new Map<string, ReturnType<typeof loadCool>>();
async function loadCool(id: string) {
    const slug = id.slice(5);
    const result = await request<{ title?: string; rows: Row[] }>('chapters', slug);
    const seen = new Set<string>();
    const chapters = result.rows.reverse().flatMap(row => {
        if (!/^[\w.-]+\/\d+$/.test(row.id) || seen.has(row.id) || !row.name) return [];
        seen.add(row.id);
        const label = result.title && row.name.startsWith(result.title)
            ? row.name.slice(result.title.length).trim() : row.name;
        const number = Number(label.match(/(?:^|chapter\s+)(\d+(?:\.\d+)?)/i)?.[1]);
        return [{ id: id + '/' + row.id, title: label || row.name,
            number: Number.isFinite(number) ? number : seen.size,
            url: base + '/chapter/' + row.id + '/' }];
    });
    return { id, title: result.title, chapters, source: 'NovelCool' };
}

export function coolDetails(id: string, refresh = false) {
    const prior = recent.get(id);
    if (!refresh && prior) return prior;
    const lookup = loadCool(id);
    if (recent.size >= 8) recent.delete(recent.keys().next().value!);
    recent.set(id, lookup);
    const forget = () => { if (recent.get(id) === lookup) recent.delete(id); };
    void lookup.then(result => {
        if (!result.chapters.length) forget();
        else setTimeout(forget, 15 * 60_000);
    }, forget);
    return lookup;
}

export async function coolContent(id: string): Promise<LNChapterContent> {
    const [novelId, ...path] = id.split('/');
    if (!/^cool:[\w.-]+$/.test(novelId) || !/^[\w.-]+\/\d+$/.test(path.join('/'))) throw Error('Invalid novel chapter');
    const { paragraphs, title } = await request<{ paragraphs: string[]; title?: string }>('read', path.join('/'));
    const content = paragraphs.map(line => {
        const p = document.createElement('p');
        p.textContent = line;
        return p.outerHTML;
    }).join('\n');
    if (!content.trim()) throw Error('Empty NovelCool chapter');
    const chapters = (await recent.get(novelId)?.catch(() => null))?.chapters || [];
    const i = chapters.findIndex(ch => ch.id === id);
    return { id, novelId, content, title: chapters[i]?.title || title || 'Chapter',
        chapterNumber: chapters[i]?.number ?? 1, prevChapterId: chapters[i - 1]?.id,
        nextChapterId: i < 0 ? undefined : chapters[i + 1]?.id };
}
