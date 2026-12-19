import assert from 'node:assert/strict';
import test from 'node:test';
import { providers, resolveReading, type Source } from '../src/services/readingSources';
import { buddyDetails, comizyDetails, dexDetails, findBuddy, nativeMangaPages } from '../src/platform/sources/reading';

test('Japanese novel projects fall back when withdrawn and never affect manga sources', async () => {
    assert.deepEqual(providers.manga, ['mangakatana', 'comizy', 'dex']);
    assert.ok(providers.ln.includes('bt'));
    const load = async (source: Source) => ({ chapters: source === 'buddy' ? ['available'] : [] });
    assert.deepEqual(await resolveReading('ln', 'withdrawn-project', 'auto', load, 'bt'), { chapters: ['available'] });
    assert.equal(await resolveReading('ln', 'manual-project', 'bt', load), null);
});

test('empty manga lists lose, identical calls share work and timeouts allow fallback', async () => {
    const calls: Source[] = [];
    const load = async (source: Source) => {
        calls.push(source);
        if (source === 'mangakatana') return new Promise<never>(() => {});
        if (source === 'comizy') return { chapters: [] };
        return { chapters: [source] };
    };
    const result = resolveReading('manga', '1', 'auto', load, undefined, 40);
    assert.equal(result, resolveReading('manga', '1', 'auto', load));
    assert.deepEqual(await result, { chapters: ['dex'] });
    assert.deepEqual(calls, ['mangakatana', 'comizy', 'dex']);
});

test('explicit selections never silently fall back to a different edition', async () => {
    const calls: Source[] = [];
    const result = await resolveReading('ln', '1', 'cool', async s => {
        calls.push(s);
        return { chapters: [] };
    });
    assert.equal(result, null);
    assert.deepEqual(calls, ['cool']);
});

test('the first nonempty result wins even when the preferred provider stalls', async () => {
    const result = await resolveReading('ln', '2', 'auto', async s =>
        s === 'anf' ? new Promise<never>(() => {}) : { chapters: [s] }, 'anf', 50);
    assert.deepEqual(result, { chapters: ['buddy'] });
});

test('source-qualified chapter IDs, series matching and resolvable image pages', async t => {
    const invoke = async (_command: string, args: {source: Source; operation: string; key: string}) => {
        const {source, operation} = args;
        if (source === 'dex') {
            if (operation === 'search') return { data: [
                { id: 'bad', attributes: { links: { al: '11' }, title: { en: 'Alpha' }, altTitles: [] } },
                { id: 'book', attributes: { links: { al: '12' } } },
            ] };
            if (operation === 'read') return { baseUrl: 'https://test.invalid', chapter: { hash: 'hash', data: ['1.jpg'] } };
            return { total: 3, data: [
                { id: 'external', attributes: { chapter: '3', pages: 1, externalUrl: 'https://test.invalid' } },
                { id: 'a', attributes: { chapter: '2.5', pages: 2 } },
                { id: 'b', attributes: { chapter: '2.5', pages: 2 } },
            ] };
        }
        if (operation === 'search') return [
            { id: '1', name: 'Alpha (Web Novel)', url: '/titles/1-alpha' },
            { id: '2', name: source === 'buddy' ? 'Alpha (Light Novel)' : 'Alpha', url: '/titles/2-alpha' },
        ];
        if (operation === 'read') return { pages: [{ url: 'https://test.invalid/1.webp' }] };
        return { data: { chapters: [2, 1].map(n => ({ id: String(n), name: 'Chapter ' + n, url: '/titles/2-alpha/c' + n })) } };
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
    assert.equal(await findBuddy(['Alpha']), 'buddy:2-alpha');
    assert.deepEqual((await buddyDetails('buddy:2-alpha')).chapters.map(ch => ch.number), [1, 2]);
    const manga = await comizyDetails(['Alpha']);
    assert.equal(manga?.chapters[0].id, 'comizy:2');
    assert.equal((await nativeMangaPages(manga!.chapters[0].url))[0].pageNumber, 1);
    const dex = await dexDetails(['Alpha'], '12');
    assert.equal(dex?.id, 'dex:book');
    assert.deepEqual(dex?.chapters.map(ch => ch.id), ['dex:a']);
    assert.equal((await nativeMangaPages(dex!.chapters[0].url))[0].imageUrl, 'https://test.invalid/data/hash/1.jpg');
});
