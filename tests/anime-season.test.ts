import assert from 'node:assert/strict';
import test from 'node:test';
import { getHomeSeason } from '../src/utils/animeSeason';

test('the home lineup rolls over in December and uses the premiere year', () => {
    assert.equal(getHomeSeason(new Date(2026, 10, 30)).label, 'Fall 2026');
    const winter = getHomeSeason(new Date(2026, 11, 1));
    assert.equal(winter.label, 'Winter 2027');
    assert.equal(winter.start, '2027-01-01');
    assert.equal(winter.end, '2027-03-31');
    assert.deepEqual(getHomeSeason(new Date(2027, 0, 1)), winter);
});

test('home season labels and release windows change together', () => {
    for (const [month, season, start] of [
        [2, 'SPRING', '04'], [5, 'SUMMER', '07'], [8, 'FALL', '10'],
    ] as const) {
        const current = getHomeSeason(new Date(2027, month, 1));
        assert.equal(current.season, season);
        assert.equal(current.start, `2027-${start}-01`);
        assert.notEqual(current.key, getHomeSeason(new Date(2027, month, 0)).key);
    }
});
