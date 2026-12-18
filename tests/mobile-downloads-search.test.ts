import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesSearchTitle, resolveSearchAlias } from '../src/utils/searchIntelligence';
import { retryTransfer, runDownloadWorkers } from '../src/services/downloadWorkers';
import { storage } from '../src/utils/storage';
import { addDownloadedSeries } from '../src/utils/downloadLibrary';
import { readLNReadList } from '../src/utils/lnReadList';

test('search accepts case, punctuation, initials, scripts and alternative titles', () => {
    for (const alias of ['aot', 'A.O.T.', 'A o T', 'ＳＮＫ', 'shingeki no kyojin', '進撃の巨人']) {
        assert.equal(resolveSearchAlias(alias), 'Attack on Titan');
        assert.ok(matchesSearchTitle(alias, 'Attack on Titan Season 2'));
    }
    assert.equal(resolveSearchAlias('onepiece'), 'One Piece');
    assert.equal(resolveSearchAlias('ToG'), 'Tower of God');
    assert.equal(resolveSearchAlias('orv'), "Omniscient Reader's Viewpoint");
    assert.ok(matchesSearchTitle('dungeon meshi', 'Delicious in Dungeon'));
    assert.ok(matchesSearchTitle('tmat', 'The Moon and Tide'));
    assert.ok(matchesSearchTitle('frieren', 'Sōsō no Frieren'));
    assert.ok(!matchesSearchTitle('aot', 'The Moon and Tide'));
    assert.equal(resolveSearchAlias('constructor'), null);
});

test('downloads add one entry per library and preserve existing progress', () => {
    const values = new Map<string, string>();
    Object.assign(globalThis, {
        window: new EventTarget(),
        localStorage: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
        },
    });
    for (const kind of ['anime', 'manga', 'ln'] as const) {
        addDownloadedSeries(kind, 32, 'First', 'cover');
        addDownloadedSeries(kind, '32', 'Changed', 'replacement');
        addDownloadedSeries(kind, 'provider-first', 'FIRST!', 'replacement');
        addDownloadedSeries(kind, 'provider-first', 'First', 'replacement');
        addDownloadedSeries(kind, 'vault-private', 'Private', '');
    }
    addDownloadedSeries('manga', 'manga-32', 'Alternative translation', 'replacement', 32);
    assert.equal(storage.getWatchList()[0].status, 'plan_to_watch');
    assert.equal(storage.getReadList()[0].status, 'plan_to_read');
    for (const list of [storage.getWatchList(), storage.getReadList(), readLNReadList()]) {
        assert.equal(list.length, 1);
        assert.equal(list[0].title, 'First');
    }
    storage.addToWatchList({ id: '33', title: 'Finished', image: '', currentProgress: 12 }, 'completed');
    addDownloadedSeries('anime', 33, 'Finished', '');
    assert.equal(storage.getWatchList()[0].currentProgress, 12);
    assert.equal(storage.getWatchList()[0].status, 'completed');
});

test('workers refill without waiting for a slow page and keep concurrency bounded', async () => {
    const started: number[] = [];
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    let active = 0;
    let peak = 0;
    await runDownloadWorkers([1, 2, 3], 2, async item => {
        started.push(item);
        peak = Math.max(peak, ++active);
        if (item === 1) await slow;
        if (item === 3) release();
        active--;
    });
    assert.deepEqual(started, [1, 2, 3]);
    assert.equal(peak, 2);
    await assert.rejects(runDownloadWorkers([1], 1, async () => { throw new Error('failed page'); }), /failed page/);
});

test('transient failure retries while explicit cancellation and storage errors stop', async () => {
    let attempts = 0;
    await retryTransfer(async () => { if (++attempts === 1) throw new Error('timeout'); });
    assert.equal(attempts, 2);
    await assert.rejects(retryTransfer(async () => ++attempts, AbortSignal.abort()), /abort/i);
    await assert.rejects(retryTransfer(async () => { attempts++; throw new Error('no space'); }), /no space/);
    assert.equal(attempts, 3);
});
