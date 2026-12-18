import assert from 'node:assert/strict';
import test from 'node:test';
import { uniqueSeries, sameSeries } from '../src/utils/seriesIdentity';

for (const [kind, catalog, provider] of [
    ['manga', '123', 'one-piece.123'],
    ['anime', 'anilist-123', '123'],
    ['novel', '123', 'anf:one-piece'],
]) {
    test(kind + ' combines library and provider results without losing catalog identity', () => {
        const first = { id: catalog, title: 'One Piece' };
        const second = { id: provider, title: 'ONE-PIECE' };
        assert.equal(sameSeries(first, second), true);
        assert.deepEqual(uniqueSeries([first, second, first]), [first]);
    });
}
test('remakes, seasons, non-Latin names and explicit editions remain separate', () => {
    const rows = [{id:1,title:'A'}, {id:2,title:'A'}, {id:'a',title:'A II'},
        {id:'b',title:'作品'}, {id:'c',title:'物語'}, {id:'ln',title:'A (LN)'}, {id:'wn',title:'A (WN)'}];
    assert.deepEqual(uniqueSeries(rows), rows);
});
test('alternate language search shares a single result', () => {
    assert.equal(uniqueSeries([{id:1,title:'Case Closed',aliases:['Detective Conan']},
        {id:'m:conan',title:'Detective Conan'}]).length, 1);
});
