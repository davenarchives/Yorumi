// Match AniList's broadcast quarters using the device's local calendar.
export function getHomeSeason(now = new Date()) {
    const index = Math.floor(now.getMonth() / 3);
    const year = now.getFullYear();
    const name = ['Winter', 'Spring', 'Summer', 'Fall'][index];
    const season = name.toUpperCase();
    const start = new Date(Date.UTC(year, index * 3, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(year, index * 3 + 3, 0)).toISOString().slice(0, 10);
    return { season, year, start, end, key: `${season}-${year}`, label: name };
}
