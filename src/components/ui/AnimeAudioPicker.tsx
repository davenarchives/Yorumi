import type { AnimeAudio } from '../../utils/animeAudio';

type Props = {
    value: AnimeAudio;
    onChange: (audio: AnimeAudio) => void;
    available?: AnimeAudio[];
};

export default function AnimeAudioPicker({ value, onChange, available }: Props) {
    return (
        <div role="group" aria-label={available ? 'Playback audio' : 'Playback and download audio'}
            className="flex h-10 shrink-0 items-center rounded-full bg-white/10 p-1 text-[13px] font-bold text-white backdrop-blur-md">
            {(['sub', 'dub'] as const).map(audio => (
                <button type="button" key={audio} aria-pressed={audio === value}
                    disabled={available && !available.includes(audio)}
                    onClick={() => { if (value !== audio) onChange(audio); }}
                    className={`h-8 min-w-14 rounded-full px-3 transition-colors disabled:opacity-40 ${value === audio
                        ? 'bg-white text-black' : 'text-white/75 enabled:hover:bg-white/10'}`}>
                    {audio === 'sub' ? 'Sub' : 'Dub'}
                </button>
            ))}
        </div>
    );
}
