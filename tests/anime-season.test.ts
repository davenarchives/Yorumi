import assert from 'node:assert/strict';
import test from 'node:test';
import { getHomeSeason } from '../src/utils/animeSeason';

test('airing stays on the current quarter through the last local day', () => {
    for (const year of [2026, 2027, 2028]) {
        for (const [index, label] of ['Winter', 'Spring', 'Summer', 'Fall'].entries()) {
            const first = new Date(year, index * 3, 1);
            const season = getHomeSeason(first);
            assert.equal(season.label, label);
            assert.equal(season.key, `${label.toUpperCase()}-${year}`);
            assert.equal(season.start, `${year}-${['01', '04', '07', '10'][index]}-01`);
            assert.equal(season.end, `${year}-${['03-31', '06-30', '09-30', '12-31'][index]}`);
            assert.notEqual(getHomeSeason(new Date(first.getTime() - 1)).key, season.key);
            assert.deepEqual(getHomeSeason(new Date(year, index * 3 + 3, 0, 23, 59, 59)), season);
        }
    }
});
