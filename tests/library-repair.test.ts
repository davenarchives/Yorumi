import test from 'node:test';
import assert from 'node:assert/strict';
import { addDownloadedSeries, repairDownloadedLibrary } from '../src/utils/downloadLibrary';
import { findCool, coolDetails } from '../src/platform/sources/novelcool';

const row = { id: '30013', title: 'One Piece', image: 'poster', downloadedAt: 456 };
for (const [kind, key] of [
    ['anime','yorumi_watch_list'], ['manga','yorumi_read_list'], ['ln','yorumi_ln_read_list_v1'],
] as const) {
    test(kind + ' repairs missing entries under quota pressure without duplicating or undoing later removals', () => {
        const cache = 'yorumi_offline_v1:ln_latest_anilist_v4';
        const values = new Map([[cache, 'rebuildable'], ['yorumi_offline_v1:ln_v4_content_7', 'saved text']]);
        const store = {
            get length() { return values.size; },
            key: (n: number) => [...values.keys()][n] ?? null,
            getItem: (k: string) => values.get(k) ?? null,
            removeItem: (k: string) => values.delete(k),
            setItem(k: string, value: string) {
                if (values.has(cache)) throw new DOMException('full', 'QuotaExceededError');
                values.set(k, value);
            },
        };
        Object.assign(globalThis, { window: new EventTarget(), localStorage: store });
        const current = {id:'30104', title:'Yotsuba&!', status:'completed', addedAt: 123, image:'cover'};
        values.set(key, JSON.stringify([current]));
        const repair = () => repairDownloadedLibrary(kind, [row, row, {...row, id:'alt', title:'One Piece!'},
            {...row, id:'vault-private', title:'Private'}], item => item);
        repair();
        repair();
        const list = () => JSON.parse(values.get(key)!);
        assert.equal(list().length, 2);
        assert.deepEqual(list()[0], current);
        assert.equal(list()[1].id, row.id);
        assert.equal(values.has(cache), false);
        assert.equal(values.get('yorumi_offline_v1:ln_v4_content_7'), 'saved text');
        // A list imported by another writer should win over an older memory snapshot.
        values.set(key, JSON.stringify([current]));
        repair();
        addDownloadedSeries(kind, '9', 'New title', 'cover');
        assert.deepEqual(list().map((i: {id:string}) => i.id), ['9','30104']);
    });
}

test('Violet preserves source identity and rejects other editions and duplicate rows', async t => {
    const invoke = async (_cmd: string, args: {operation: string; key: string}) => {
        if (args.operation === 'search') return [
            { id:'Alpha-WN', name:'Alpha' }, { id:'Alpha-LN', name:'Alpha' },
        ];
        assert.equal(args.key, 'Alpha-LN');
        return {title:'Alpha', rows: [
            {id:'Alpha-Chapter-2/88', name:'Alpha Chapter 2'},
            {id:'Alpha-Chapter-1/77', name:'Alpha Chapter 1'},
            {id:'Alpha-Chapter-1/77', name:'Alpha Chapter 1'},
            {id:'../bad', name:'invalid'},
        ]};
    };
    Object.assign(globalThis, {window: {__TAURI_INTERNALS__:{invoke}}});
    assert.equal(await findCool(['Alpha']), 'cool:Alpha-LN');
    assert.equal(await findCool(['Alpha (Web Novel)']), 'cool:Alpha-WN');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const details = await coolDetails('cool:Alpha-LN');
    assert.deepEqual(details.chapters.map(c=>c.id), ['cool:Alpha-LN/Alpha-Chapter-1/77','cool:Alpha-LN/Alpha-Chapter-2/88']);

});
