import test from 'node:test';
import assert from 'node:assert/strict';
import { getStudioDirectory, getLocalAniListStudioPage } from '../src/platform/sources/anilistAnime';

test('directory searches the requested page, skips producers and shares simultaneous requests', async t => {
    const studio = { id: 803, name: 'TRIGGER', isAnimationStudio: true, favourites: 200 };
    const mock = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const { variables } = JSON.parse(String(init.body));
        assert.deepEqual(variables, { page: 2, search: 'trigger', sort: ['SEARCH_MATCH', 'ID'] });
        return Response.json({ data: { Page: {
            pageInfo: { hasNextPage: true },
            studios: [studio, { id: 1, name: 'Producer', isAnimationStudio: false }],
        } } });
    });
    const results = await Promise.all([getStudioDirectory(' trigger ', 2), getStudioDirectory('trigger', 2)]);
    assert.equal(mock.mock.callCount(), 1);
    for (const result of results) assert.deepEqual(result, { studios: [studio], hasNextPage: true });
});

test('exact studio lookup never substitutes a similarly named company for an empty catalog', async t => {
    const mock = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const { variables } = JSON.parse(String(init.body));
        assert.equal(variables.id, 123);
        assert.equal(variables.name, undefined);
        return Response.json({ data: { Page: { studios: [] } } });
    });
    const result = await getLocalAniListStudioPage('Studio Example', 1, 'popular', 123);
    assert.deepEqual(result.media, []);
    assert.equal(mock.mock.callCount(), 1);
});
