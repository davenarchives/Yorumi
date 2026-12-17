export interface Anime {
    mal_id: number;
    id?: number; // AniList ID
    anilistId?: number;
    tmdbId?: number;
    mappingId?: number;
    source?: 'anilist' | 'mal' | 'tmdb' | 'scraper';
    canonicalKey?: string;
    scraperId?: string; // Scraper session ID for hybrid lookup
    title: string;
    title_japanese?: string;
    title_english?: string;
    title_romaji?: string;
    synonyms?: string[];
    images: {
        jpg: {
            image_url: string;
            large_image_url: string;
        };
    };
    score: number;
    rank?: number;
    status: string;
    type: string;
    episodes: number | null;
    resumeEpisodeNumber?: number; // Provisional display only, never a provider count
    year?: number;
    synopsis?: string;
    genres?: { mal_id: number; name: string; }[];
    studios?: { mal_id: number; name: string; }[];
    producers?: { mal_id: number; name: string; }[];
    aired?: {
        from?: string;
        to?: string;
        string?: string;
    };
    duration?: string;
    rating?: string;
    season?: string;

    anilist_banner_image?: string;
    anilist_cover_image?: string;
    logoUrl?: string; // Fanart.tv logo URL
    logoSource?: 'fanart' | 'fallback'; // Source of the logo
    latestEpisode?: number; // For ongoing anime - the latest aired episode
    nextAiringEpisode?: {
        episode: number;
        timeUntilAiring: number;
    };
    characters?: {
        edges: {
            role: string;
            node: {
                id: number;
                name: { full: string };
                image: { large: string };
            };
            voiceActors: {
                id: number;
                name: { full: string };
                image: { large: string };
                languageV2: string;
            }[];
        }[];
    };
    trailer?: {
        id: string; // Youtube ID
        site: string;
        thumbnail: string;
    };
    episodeMetadata?: {
        title: string;
        thumbnail: string;
        url: string;
        site: string;
    }[];
    relations?: {
        edges: {
            relationType: string;
            node: {
                id: number;
                idMal?: number;
                type?: string;
                title: { romaji: string; english?: string; native?: string };
                coverImage: { large: string; extraLarge?: string };
                bannerImage?: string;
                format: string;
                episodes?: number | null;
                status?: string;
                season?: string;
                seasonYear?: number;
                startDate?: { year?: number; month?: number; day?: number };
            };
        }[];
    };
    recommendations?: {
        edges?: {
            node?: {
                mediaRecommendation?: {
                    id: number;
                    idMal?: number;
                    title?: { romaji?: string; english?: string; native?: string };
                    coverImage?: { large?: string; extraLarge?: string };
                    bannerImage?: string;
                    format?: string;
                    episodes?: number | null;
                    status?: string;
                    genres?: string[];
                    averageScore?: number;
                };
            };
        }[];
        nodes?: {
            mediaRecommendation?: {
                id: number;
                idMal?: number;
                title?: { romaji?: string; english?: string; native?: string };
                coverImage?: { large?: string; extraLarge?: string };
                bannerImage?: string;
                format?: string;
                episodes?: number | null;
                status?: string;
                genres?: string[];
                averageScore?: number;
            };
        }[];
    };
    seasonChain?: Anime[];
    countryOfOrigin?: string;
}

export interface Episode {
    session: string;
    episodeNumber: string;
    duration?: string;
    title?: string;
    snapshot?: string;
    thumbnail?: string;
    overview?: string;
    airDate?: string | null;
    playbackEpisodeNumber?: number;
    tmdbSeason?: number;
    tmdbEpisode?: number;
    _tmdbAbsolute?: number;
}
