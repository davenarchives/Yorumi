import CatalogBackButton from '../components/ui/CatalogBackButton';
import { Heart } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import MangaCard from '../features/manga/components/MangaCard';
import { useFavoriteManga } from '../hooks/useFavoriteManga';

export default function FavoriteMangaPage() {
    const navigate = useNavigate();
    const { favorites, loading, removeFavorite } = useFavoriteManga();

    return (
        <div className="min-h-screen bg-[#07090d] pt-24 pb-12">
            <div className="max-w-[1400px] mx-auto px-4 md:px-8">
                <CatalogBackButton onBack={() => navigate('/profile?tab=manga-overview')}>Favorite Mangas</CatalogBackButton>

                {loading ? (
                    <div className="text-gray-400">Loading favorites...</div>
                ) : favorites.length === 0 ? (
                    <div className="rounded-2xl border border-white/10 bg-white/5 p-10 text-center">
                        <Heart className="w-10 h-10 text-gray-600 mx-auto mb-3" />
                        <p className="text-gray-400">No favorite manga yet.</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-5">
                        {favorites.map((item) => {
                            const mangaData: any = {
                                mal_id: parseInt(item.id),
                                title: item.title,
                                images: { jpg: { large_image_url: item.image, image_url: item.image } },
                                score: 0,
                                type: 'Manga',
                                status: 'UNKNOWN',
                                chapters: null,
                                volumes: null,
                                genres: [],
                                synopsis: ''
                            };

                            return (
                                <MangaCard
                                    key={item.id}
                                    manga={mangaData}
                                    onClick={() => navigate(`/manga/details/${item.id}`, { state: { manga: mangaData } })}

                                    inList={true}
                                    onToggleList={() => removeFavorite(item.id)}
                                    disableTilt
                                />
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
