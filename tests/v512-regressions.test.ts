import test from 'node:test';
import assert from 'node:assert/strict';
import {
    resolveSearchAlias,
    scoreSearchRelevance,
    suggestSearchCorrection,
} from '../src/utils/searchIntelligence.ts';
import {
    extractChapterNumberToken,
    findSavedLNPosition,
    findSavedMangaPosition,
} from '../src/utils/readingPosition.ts';
import {
    DEFAULT_SUBTITLE_PREFERENCES,
    buildSubtitleCueStyle,
    resolvePreferredSubtitleTrack,
} from '../src/utils/subtitlePreferences.ts';
import {
    filterAnimeEpisodesForOffline,
    filterLNChaptersForOffline,
    filterMangaChaptersForOffline,
    isPlayableAnimeDownload,
    isPlayableLNDownload,
    isPlayableMangaDownload,
} from '../src/utils/offlineFiltering.ts';

test('search intelligence resolves common acronyms and aliases accurately', () => {
    assert.equal(resolveSearchAlias('aot'), 'Attack on Titan');
    assert.equal(resolveSearchAlias('snk'), 'Attack on Titan');
    assert.equal(resolveSearchAlias('jjk'), 'Jujutsu Kaisen');
    assert.equal(resolveSearchAlias('opm'), 'One-Punch Man');
    assert.equal(resolveSearchAlias('tensura'), 'That Time I Got Reincarnated as a Slime');
    assert.equal(resolveSearchAlias('cote'), 'Classroom of the Elite');
    assert.equal(resolveSearchAlias('orv'), "Omniscient Reader's Viewpoint");
});

test('search relevance ranks exact > alias > prefix > partial > fuzzy', () => {
    const exact = scoreSearchRelevance('Solo Leveling', 'Solo Leveling');
    const prefix = scoreSearchRelevance('Solo Leveling', 'Solo Leveling: Arise from the Shadow');
    const partial = scoreSearchRelevance('Leveling', 'Solo Leveling');
    const fuzzy = scoreSearchRelevance('Solo Levling', 'Solo Leveling');
    const miss = scoreSearchRelevance('Solo Leveling', 'Chainsaw Man');

    assert.ok(exact > prefix, `expected exact (${exact}) > prefix (${prefix})`);
    assert.ok(prefix > partial, `expected prefix (${prefix}) > partial (${partial})`);
    assert.ok(partial > fuzzy, `expected partial (${partial}) > fuzzy (${fuzzy})`);
    assert.ok(fuzzy > 0, `expected fuzzy (${fuzzy}) > 0`);
    assert.equal(miss, 0);

    const dynamicAcronym = scoreSearchRelevance('frieren', "Frieren: Beyond Journey's End");
    assert.ok(dynamicAcronym >= 800);

    const typo = suggestSearchCorrection('jujtsu kaisen');
    assert.equal(typo?.correctedQuery, 'Jujutsu Kaisen');
});

test('manga resume position restores exact page and scroll ratio without resetting to page 1', () => {
    const saved = [
        {
            mangaId: 'solo-leveling-123',
            chapterId: 'ch-15',
            chapterNumber: '15',
            pageIndex: 11, // Page 12 of 24 (0-indexed)
            totalPages: 24,
            scrollRatio: 0.42,
            readingMode: 'longstrip',
            timestamp: 1000,
            lastRead: 1000,
            mangaTitle: 'Solo Leveling',
            mangaImage: 'https://example.com/sl.jpg',
        },
    ];

    const restored = findSavedMangaPosition(
        saved,
        { id: 'solo-leveling-123', title: 'Solo Leveling' },
        { id: 'ch-15', url: '/c15', title: 'Chapter 15' },
    );

    assert.ok(restored);
    assert.equal(restored.pageIndex, 11);
    assert.equal(restored.totalPages, 24);
    assert.equal(restored.scrollRatio, 0.42);
    assert.equal(extractChapterNumberToken('Chapter 10.5 - Extra'), '10.5');

    // Different chapter should NOT restore chapter 15's page 12
    const otherChapter = findSavedMangaPosition(
        saved,
        { id: 'solo-leveling-123', title: 'Solo Leveling' },
        { id: 'ch-16', url: '/c16', title: 'Chapter 16' },
    );
    assert.equal(otherChapter, null);
});

test('light novel resume restores mid-chapter scroll position', () => {
    const saved = [
        {
            novelId: 'orv-1',
            novelTitle: "Omniscient Reader's Viewpoint",
            coverImage: '',
            chapterId: 'anf:orv/ch-42',
            chapterNumber: 42,
            chapterTitle: 'Chapter 42',
            scrollRatio: 0.58,
            scrollTop: 1420,
            updatedAt: new Date().toISOString(),
        },
    ];

    const restored = findSavedLNPosition(saved, 'orv-1', 'anf:orv/ch-42', 42);
    assert.ok(restored);
    assert.equal(restored.scrollRatio, 0.58);
    assert.equal(restored.scrollTop, 1420);
});

test('subtitle language resolution respects Off, preferred language, English fallback, and first track', () => {
    const tracks = [
        { lang: 'Spanish - Español' },
        { lang: 'English' },
        { lang: 'Arabic' },
        { lang: 'Tagalog' },
    ];

    assert.deepEqual(resolvePreferredSubtitleTrack(tracks, 'off'), { enabled: false, index: -1 });
    assert.deepEqual(resolvePreferredSubtitleTrack(tracks, 'ar'), { enabled: true, index: 2 });
    assert.deepEqual(resolvePreferredSubtitleTrack(tracks, 'tl'), { enabled: true, index: 3 });
    // Unavailable preferred language falls back to English
    assert.deepEqual(resolvePreferredSubtitleTrack(tracks, 'ko'), { enabled: true, index: 1 });
    // No English track falls back to first available track
    assert.deepEqual(resolvePreferredSubtitleTrack([{ lang: 'French' }, { lang: 'German' }], 'ko'), {
        enabled: true,
        index: 0,
    });
});

test('subtitle cue style scales font size and applies bold and background opacity in Yorumi theme', () => {
    const style = buildSubtitleCueStyle(
        {
            ...DEFAULT_SUBTITLE_PREFERENCES,
            fontSizePercent: 150,
            bold: false,
            backgroundOpacity: 50,
        },
        16,
    );
    assert.equal(style.fontSize, '24px');
    assert.equal(style.fontWeight, 400);
    assert.equal(style.color, '#ffffff');
    assert.equal(style.backgroundColor, 'rgba(0, 0, 0, 0.50)');
    assert.equal(style.textShadow, '0 1px 3px rgba(0,0,0,0.95)');
});

test('offline anime filtering shows ONLY playable downloaded episodes (never undownloaded cached eps)', () => {
    const cachedEpisodes = [
        { episodeNumber: '1', playbackEpisodeNumber: 13, title: 'Ep 1' },
        { episodeNumber: '2', playbackEpisodeNumber: 14, title: 'Ep 2' },
        { episodeNumber: '3', playbackEpisodeNumber: 15, title: 'Ep 3' },
    ];
    const downloads = [
        {
            id: 'al-1_ep_14',
            animeId: 'al-1',
            animeTitle: 'Show S2',
            animeImage: '',
            episodeNumber: 14,
            filePath: '/storage/ep14.mp4',
            fileSize: 52_000_000,
            downloadedAt: 1000,
            playable: true,
        },
        {
            id: 'al-1_ep_15',
            animeId: 'al-1',
            animeTitle: 'Show S2',
            animeImage: '',
            episodeNumber: 15,
            fileSize: 0,
            downloadedAt: 1001,
            playable: false,
        },
    ];

    assert.equal(isPlayableAnimeDownload(downloads[0]), true);
    assert.equal(isPlayableAnimeDownload(downloads[1]), false);

    const filtered = filterAnimeEpisodesForOffline(
        cachedEpisodes,
        downloads,
        (ep) => ep,
        (d) => ({ episodeNumber: String(d.episodeNumber), playbackEpisodeNumber: d.episodeNumber, title: `Episode ${d.episodeNumber}` }),
    );
    assert.deepEqual(filtered.map((e) => e.playbackEpisodeNumber), [14]);

    // When 0 playable downloads exist offline, cached episodes must NOT leak through
    const emptyOffline = filterAnimeEpisodesForOffline(
        cachedEpisodes,
        [],
        (ep) => ep,
        (d) => ({ episodeNumber: String(d.episodeNumber), playbackEpisodeNumber: d.episodeNumber, title: `Episode ${d.episodeNumber}` }),
    );
    assert.deepEqual(emptyOffline, []);
});

test('offline manga filtering shows ONLY completed downloaded chapters', () => {
    const cachedChapters = [
        { id: 'c3', title: 'Chapter 3', url: '/c3' },
        { id: 'c2', title: 'Chapter 2', url: '/c2' },
        { id: 'c1', title: 'Chapter 1', url: '/c1' },
    ];
    const downloads = [
        {
            id: 'm1_ch_c2',
            mangaId: 'm1',
            mangaTitle: 'Solo Leveling',
            mangaImage: '',
            chapterId: 'c2',
            chapterTitle: 'Chapter 2',
            chapterUrl: '/c2',
            pages: [{ pageNumber: 1, imageUrl: 'blob:1' }],
            totalPages: 20,
            downloadedAt: 1000,
        },
        {
            id: 'm1_ch_c3',
            mangaId: 'm1',
            mangaTitle: 'Solo Leveling',
            mangaImage: '',
            chapterId: 'c3',
            chapterTitle: 'Chapter 3',
            chapterUrl: '/c3',
            pages: [],
            totalPages: 0,
            downloadedAt: 1001,
        },
    ];

    assert.equal(isPlayableMangaDownload(downloads[0]), true);
    assert.equal(isPlayableMangaDownload(downloads[1]), false);

    const filtered = filterMangaChaptersForOffline(cachedChapters, downloads);
    assert.deepEqual(filtered.map((c) => c.id), ['c2']);
    assert.deepEqual(filterMangaChaptersForOffline(cachedChapters, []), []);
});

test('search relevance matches punctuation and whitespace variations like Ctrl+alt +resign', () => {
    const exactish = scoreSearchRelevance('Ctrl+alt +resign', 'Ctrl+Alt+Resign');
    const unrelated = scoreSearchRelevance('Ctrl+alt +resign', 'Attack on Titan');
    assert.ok(exactish >= 800, `expected high score for punctuation/whitespace match, got ${exactish}`);
    assert.equal(unrelated, 0);
});

test('offline light novel filtering shows ONLY readable downloaded chapters', () => {
    const cachedChapters = [
        { id: 'ln-1', number: 1, title: 'Chapter 1', url: 'ln-1' },
        { id: 'ln-2', number: 2, title: 'Chapter 2', url: 'ln-2' },
        { id: 'ln-3', number: 3, title: 'Chapter 3', url: 'ln-3' },
    ];
    const downloads = [
        {
            id: 'n1_ch_ln-3',
            novelId: 'n1',
            novelTitle: 'ORV',
            novelImage: '',
            chapterId: 'ln-3',
            chapterTitle: 'Chapter 3',
            chapterNumber: 3,
            content: '<p>Chapter 3 body text</p>',
            downloadedAt: 1000,
        },
        {
            id: 'n1_ch_ln-2',
            novelId: 'n1',
            novelTitle: 'ORV',
            novelImage: '',
            chapterId: 'ln-2',
            chapterTitle: 'Chapter 2',
            chapterNumber: 2,
            content: '   ',
            downloadedAt: 1001,
        },
    ];

    assert.equal(isPlayableLNDownload(downloads[0]), true);
    assert.equal(isPlayableLNDownload(downloads[1]), false);

    const filtered = filterLNChaptersForOffline(cachedChapters, downloads);
    assert.deepEqual(filtered.map((c) => c.id), ['ln-3']);
    assert.deepEqual(filterLNChaptersForOffline(cachedChapters, []), []);
});
