import CatalogBackButton from '../components/ui/CatalogBackButton';
import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import MangaCard from '../features/manga/components/MangaCard';
import Pagination from '../components/ui/Pagination';
import MangaCardSkeleton from '../features/manga/components/MangaCardSkeleton';
import type { Manga } from '../types/manga';
import { API_BASE } from '../config/api';

// Helper to map AniList response to our Manga interface format
const mapAnilistToManga = (item: any): Manga => ({
    mal_id: item.id, // Use AniList ID as primary for routing
    id: item.id,
    title: item.title?.english || item.title?.romaji || 'Unknown',
    title_english: item.title?.english,
    title_romaji: item.title?.romaji,
    title_native: item.title?.native,
    images: {
        jpg: {
            image_url: item.coverImage?.large || '',
            large_image_url: item.coverImage?.extraLarge || item.coverImage?.large || ''
        }
    },
    synopsis: item.description?.replace(/<[^>]*>/g, '') || '',
    type: item.format,
    chapters: item.chapters,
    volumes: item.volumes,
    score: item.averageScore ? item.averageScore / 10 : 0,
    status: item.status,
    genres: item.genres?.map((g: string) => ({ name: g, mal_id: 0 })) || [],
    countryOfOrigin: item.countryOfOrigin,
});

export default function MangaGenrePage() {
    const { name } = useParams<{ name: string }>();
    const navigate = useNavigate();
    const [mangaList, setMangaList] = useState<Manga[]>([]);
    const [loading, setLoading] = useState(true);
    const [currentPage, setCurrentPage] = useState(1);
    const [lastPage, setLastPage] = useState(1);

    const genreName = decodeURIComponent(name || '');

    useEffect(() => {
        const fetchMangaByGenre = async () => {
            setLoading(true);
            try {
                const res = await fetch(`${API_BASE}/anilist/manga/genre/${encodeURIComponent(genreName)}?page=${currentPage}&limit=24`);
                if (!res.ok) throw new Error('Failed to fetch');
                const data = await res.json();

                const mapped = data.media?.map(mapAnilistToManga) || [];
                setMangaList(mapped);
                setLastPage(data.pageInfo?.lastPage || 1);
            } catch (error) {
                console.error('Failed to fetch genre manga:', error);
            } finally {
                setLoading(false);
            }
        };

        if (genreName) {
            fetchMangaByGenre();
        }
    }, [genreName, currentPage]);

    const handleMangaClick = (item: Manga) => {
        navigate(`/manga/details/${item.mal_id}`, { state: { manga: item } });
    };

    return (
        <div className="min-h-screen pb-20 pt-24">
            <div className="container mx-auto px-4">
                {/* Header */}
                <CatalogBackButton onBack={() => navigate(-1)}><span className="text-yorumi-manga">{genreName}</span> Manga</CatalogBackButton>

                {/* Content */}
                {loading ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 mb-8">
                        {Array.from({ length: 12 }).map((_, i) => (
                            <MangaCardSkeleton key={i} />
                        ))}
                    </div>
                ) : mangaList.length === 0 ? (
                    <div className="text-center text-gray-500 py-20">
                        No manga found for this genre
                    </div>
                ) : (
                    <>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 mb-8">
                            {mangaList.map((item) => (
                                <MangaCard
                                    key={item.mal_id}
                                    manga={item}
                                    onClick={() => handleMangaClick(item)}
                                />
                            ))}
                        </div>

                        <Pagination
                            currentPage={currentPage}
                            lastPage={lastPage}
                            onPageChange={setCurrentPage}
                        />
                    </>
                )}
            </div>
        </div>
    );
}
