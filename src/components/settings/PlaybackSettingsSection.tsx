import {
    SUBTITLE_LANGUAGES,
    useSubtitlePreferences,
    type SubtitleLanguageCode,
} from '../../utils/subtitlePreferences';

export default function PlaybackSettingsSection() {
    const { prefs, updatePrefs } = useSubtitlePreferences();

    return (
        <div className="space-y-4">
            {/* Picture-in-Picture toggle */}
            <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#141414]">
                <button
                    type="button"
                    onClick={() => updatePrefs({ pipEnabled: !prefs.pipEnabled })}
                    className="flex w-full items-center justify-between px-4 py-3.5 text-left"
                >
                    <div className="pr-3">
                        <p className="text-sm font-semibold text-white">Picture-in-Picture</p>
                        <p className="text-xs text-zinc-400">
                            Keep watching in a floating window when leaving Yorumi
                        </p>
                    </div>
                    <span
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                            prefs.pipEnabled
                                ? 'border-yorumi-accent bg-yorumi-accent'
                                : 'border-white/25 bg-[#262626]'
                        }`}
                    >
                        <span
                            className={`inline-block h-4 w-4 rounded-full transition-transform ${
                                prefs.pipEnabled ? 'translate-x-5 bg-black' : 'translate-x-1 bg-zinc-400'
                            }`}
                        />
                    </span>
                </button>
            </div>

            {/* Default Subtitle Language */}
            <div className="rounded-2xl border border-white/[0.08] bg-[#141414] p-4">
                <p className="text-sm font-semibold text-white">Default subtitle language</p>
                <p className="mt-0.5 text-xs text-zinc-400">
                    Preferred subtitle track across episodes and servers
                </p>
                <select
                    value={prefs.preferredLanguage}
                    onChange={(e) =>
                        updatePrefs({ preferredLanguage: e.target.value as SubtitleLanguageCode })
                    }
                    className="mt-3 w-full rounded-xl border border-white/10 bg-[#1b1b20] px-3 py-2.5 text-xs font-medium text-white outline-none focus:border-yorumi-accent"
                >
                    {SUBTITLE_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code} className="bg-[#141417] text-white">
                            {lang.label}
                        </option>
                    ))}
                </select>
            </div>
        </div>
    );
}
