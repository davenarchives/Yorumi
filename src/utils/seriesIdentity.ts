// Compare provider aliases within one format. Keep numeric catalog entries
// distinct (remakes can have the same title), even when a scraper also matches.
export type SeriesIdentity = {
    id: string | number;
    title: string;
    scraperId?: string | number;
    anilistId?: string | number;
    aliases?: string[];
};

export const seriesTitle = (title: string) => title.normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '');

function identity(item: SeriesIdentity) {
    const ids = [item.id, item.scraperId, item.anilistId]
        .map(id => String(id || '').trim().replace(/^anilist[-:]/i, ''))
        .filter(id => id && id !== '0');
    const names = [item.title, ...(item.aliases ?? [])].filter(Boolean).map(seriesTitle).filter(Boolean);
    return { ids, names, catalog: ids.find(id => /^\d+$/.test(id)) };
}

export function sameSeries(left: SeriesIdentity, right: SeriesIdentity) {
    const a = identity(left);
    const b = identity(right);
    if (a.catalog && b.catalog && a.catalog !== b.catalog) return false;
    if (a.ids.some(id => b.ids.includes(id))) return true;
    if ([...a.ids, ...b.ids].some(id => /^vault[-:]/i.test(id))) return false;
    return a.names.some(name => b.names.includes(name));
}

export function uniqueSeries<T extends SeriesIdentity>(rows: T[]): T[] {
    const seen = new Map<string, ReturnType<typeof identity>>();
    const names = new Map<string, ReturnType<typeof identity>>();
    return rows.filter(row => {
        const item = identity(row);
        if (item.ids.some(id => seen.has(id))) return false;
        const repeat = item.names.some(name => {
            const prior = names.get(name);
            return prior && (!prior.catalog || !item.catalog || prior.catalog === item.catalog);
        });
        if (repeat && !item.ids.some(id => /^vault[-:]/i.test(id))) return false;
        for (const id of item.ids) seen.set(id, item);
        if (!item.ids.some(id => /^vault[-:]/i.test(id))) for (const name of item.names) names.set(name, item);
        return true;
    });
}
