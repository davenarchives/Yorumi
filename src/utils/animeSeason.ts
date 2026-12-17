// Preview each broadcast quarter a month before its January/April/July/October premieres.
export function getHomeSeason(now = new Date()) {
    const quarter = Math.floor((now.getMonth() + 1) / 3);
    const year = now.getFullYear() + (quarter === 4 ? 1 : 0);
    const index = quarter % 4;
    const name = ['Winter', 'Spring', 'Summer', 'Fall'][index];
    const season = name.toUpperCase();
    const start = new Date(Date.UTC(year, index * 3, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(year, index * 3 + 3, 0)).toISOString().slice(0, 10);
    return { season, year, start, end, key: `${season}-${year}`, label: `${name} ${year}` };
}
