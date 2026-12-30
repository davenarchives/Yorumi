import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { SubtitleTrack } from '../types/stream';

export type SubtitleLanguageCode =
    | 'en'
    | 'ar'
    | 'es'
    | 'fr'
    | 'de'
    | 'id'
    | 'pt'
    | 'tl'
    | 'ja'
    | 'ko'
    | 'zh'
    | 'hi'
    | 'tr'
    | 'ru'
    | 'it'
    | 'vi'
    | 'th'
    | 'off';

export type SubtitleFontFamily = 'sans' | 'serif' | 'rounded' | 'mono';

export interface SubtitlePreferences {
    preferredLanguage: SubtitleLanguageCode;
    fontSizePercent: number; // 50 - 200
    bold: boolean;
    fontFamily: SubtitleFontFamily;
    textColor: string;
    outlineThickness: number; // 0 - 4
    outlineColor: string;
    textShadow: boolean;
    backgroundColor: string;
    backgroundOpacity: number; // 0 - 100
    verticalPosition: number; // 0 - 40 (percent from bottom)
    pipEnabled: boolean;
}

export const SUBTITLE_LANGUAGES: Array<{ code: SubtitleLanguageCode; label: string; aliases: string[] }> = [
    { code: 'en', label: 'English', aliases: ['en', 'eng', 'english'] },
    { code: 'ar', label: 'Arabic', aliases: ['ar', 'ara', 'arabic', 'العربية'] },
    { code: 'es', label: 'Spanish', aliases: ['es', 'spa', 'spanish', 'español', 'espanol', 'latin'] },
    { code: 'fr', label: 'French', aliases: ['fr', 'fra', 'fre', 'french', 'français', 'francais'] },
    { code: 'de', label: 'German', aliases: ['de', 'deu', 'ger', 'german', 'deutsch'] },
    { code: 'id', label: 'Indonesian', aliases: ['id', 'ind', 'indonesian', 'bahasa indonesia'] },
    { code: 'pt', label: 'Portuguese', aliases: ['pt', 'por', 'portuguese', 'português', 'brazilian', 'pt-br'] },
    { code: 'tl', label: 'Tagalog', aliases: ['tl', 'fil', 'tgl', 'tagalog', 'filipino'] },
    { code: 'ja', label: 'Japanese', aliases: ['ja', 'jpn', 'japanese', '日本語'] },
    { code: 'ko', label: 'Korean', aliases: ['ko', 'kor', 'korean', '한국어'] },
    { code: 'zh', label: 'Chinese', aliases: ['zh', 'zho', 'chi', 'chinese', 'mandarin', '中文', '简体', '繁體'] },
    { code: 'hi', label: 'Hindi', aliases: ['hi', 'hin', 'hindi', 'हिन्दी'] },
    { code: 'tr', label: 'Turkish', aliases: ['tr', 'tur', 'turkish', 'türkçe', 'turkce'] },
    { code: 'ru', label: 'Russian', aliases: ['ru', 'rus', 'russian', 'русский'] },
    { code: 'it', label: 'Italian', aliases: ['it', 'ita', 'italian', 'italiano'] },
    { code: 'vi', label: 'Vietnamese', aliases: ['vi', 'vie', 'vietnamese', 'tiếng việt'] },
    { code: 'th', label: 'Thai', aliases: ['th', 'tha', 'thai', 'ไทย'] },
    { code: 'off', label: 'Off', aliases: ['off', 'none', 'disabled'] },
];

export const DEFAULT_SUBTITLE_PREFERENCES: SubtitlePreferences = {
    preferredLanguage: 'en',
    fontSizePercent: 100,
    bold: true,
    fontFamily: 'sans',
    textColor: '#ffffff',
    outlineThickness: 1,
    outlineColor: '#000000',
    textShadow: true,
    backgroundColor: '#000000',
    backgroundOpacity: 75,
    verticalPosition: 8,
    pipEnabled: true,
};

const STORAGE_KEY = 'yorumi_subtitle_prefs_v1';
const EVENT_NAME = 'yorumi-subtitle-prefs-updated';

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));

export function readSubtitlePreferences(): SubtitlePreferences {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return { ...DEFAULT_SUBTITLE_PREFERENCES };
        const parsed = JSON.parse(raw) as Partial<SubtitlePreferences>;
        return {
            preferredLanguage: SUBTITLE_LANGUAGES.some((l) => l.code === parsed.preferredLanguage)
                ? (parsed.preferredLanguage as SubtitleLanguageCode)
                : DEFAULT_SUBTITLE_PREFERENCES.preferredLanguage,
            fontSizePercent: clamp(Number(parsed.fontSizePercent ?? 100) || 100, 50, 200),
            bold: typeof parsed.bold === 'boolean' ? parsed.bold : DEFAULT_SUBTITLE_PREFERENCES.bold,
            fontFamily:
                parsed.fontFamily === 'serif' || parsed.fontFamily === 'rounded' || parsed.fontFamily === 'mono'
                    ? parsed.fontFamily
                    : 'sans',
            textColor: typeof parsed.textColor === 'string' && parsed.textColor.startsWith('#')
                ? parsed.textColor
                : DEFAULT_SUBTITLE_PREFERENCES.textColor,
            outlineThickness: clamp(Number(parsed.outlineThickness ?? 1), 0, 4),
            outlineColor: typeof parsed.outlineColor === 'string' && parsed.outlineColor.startsWith('#')
                ? parsed.outlineColor
                : DEFAULT_SUBTITLE_PREFERENCES.outlineColor,
            textShadow: typeof parsed.textShadow === 'boolean' ? parsed.textShadow : DEFAULT_SUBTITLE_PREFERENCES.textShadow,
            backgroundColor: typeof parsed.backgroundColor === 'string' && parsed.backgroundColor.startsWith('#')
                ? parsed.backgroundColor
                : DEFAULT_SUBTITLE_PREFERENCES.backgroundColor,
            backgroundOpacity: clamp(Number(parsed.backgroundOpacity ?? 75), 0, 100),
            verticalPosition: clamp(Number(parsed.verticalPosition ?? 8), 0, 40),
            pipEnabled: typeof parsed.pipEnabled === 'boolean' ? parsed.pipEnabled : DEFAULT_SUBTITLE_PREFERENCES.pipEnabled,
        };
    } catch {
        return { ...DEFAULT_SUBTITLE_PREFERENCES };
    }
}

export function writeSubtitlePreferences(patch: Partial<SubtitlePreferences>): SubtitlePreferences {
    const next = { ...readSubtitlePreferences(), ...patch };
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
        // Ignore quota errors
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
    }
    return next;
}

export function resetSubtitlePreferences(): SubtitlePreferences {
    const current = readSubtitlePreferences();
    return writeSubtitlePreferences({
        ...DEFAULT_SUBTITLE_PREFERENCES,
        pipEnabled: current.pipEnabled,
    });
}

export function useSubtitlePreferences() {
    const [prefs, setPrefs] = useState<SubtitlePreferences>(readSubtitlePreferences);

    useEffect(() => {
        const onUpdate = (event: Event) => {
            const detail = (event as CustomEvent<SubtitlePreferences>).detail;
            setPrefs(detail ?? readSubtitlePreferences());
        };
        const onStorage = (event: StorageEvent) => {
            if (event.key === null || event.key === STORAGE_KEY) {
                setPrefs(readSubtitlePreferences());
            }
        };
        window.addEventListener(EVENT_NAME, onUpdate);
        window.addEventListener('storage', onStorage);
        return () => {
            window.removeEventListener(EVENT_NAME, onUpdate);
            window.removeEventListener('storage', onStorage);
        };
    }, []);

    return {
        prefs,
        updatePrefs: (patch: Partial<SubtitlePreferences>) => setPrefs(writeSubtitlePreferences(patch)),
        resetPrefs: () => setPrefs(resetSubtitlePreferences()),
    };
}

const matchesLanguageCode = (rawTrackLabel: string, code: SubtitleLanguageCode): boolean => {
    const entry = SUBTITLE_LANGUAGES.find((l) => l.code === code);
    if (!entry) return false;
    const normalized = rawTrackLabel.trim().toLowerCase();
    return entry.aliases.some(
        (alias) =>
            normalized === alias ||
            normalized.startsWith(`${alias} `) ||
            normalized.startsWith(`${alias}-`) ||
            normalized.startsWith(`${alias}_`) ||
            normalized.includes(`(${alias})`) ||
            normalized.includes(alias)
    );
};

/**
 * Resolves the initial subtitle track index for a new episode/server:
 * - Respects explicit 'off'
 * - Matches preferred language
 * - Falls back to English, then first available track
 */
export function resolvePreferredSubtitleTrack(
    tracks: Pick<SubtitleTrack, 'lang'>[],
    preferredLanguage: SubtitleLanguageCode,
): { enabled: boolean; index: number } {
    if (preferredLanguage === 'off') {
        return { enabled: false, index: -1 };
    }
    if (!tracks || tracks.length === 0) {
        return { enabled: false, index: -1 };
    }

    const preferredIdx = tracks.findIndex((t) => matchesLanguageCode(t.lang || '', preferredLanguage));
    if (preferredIdx !== -1) {
        return { enabled: true, index: preferredIdx };
    }

    if (preferredLanguage !== 'en') {
        const englishIdx = tracks.findIndex((t) => matchesLanguageCode(t.lang || '', 'en'));
        if (englishIdx !== -1) {
            return { enabled: true, index: englishIdx };
        }
    }

    return { enabled: true, index: 0 };
}

const hexToRgba = (hex: string, opacityPercent: number): string => {
    const clean = hex.replace('#', '');
    const full = clean.length === 3
        ? clean.split('').map((c) => c + c).join('')
        : clean.padEnd(6, '0').slice(0, 6);
    const r = Number.parseInt(full.slice(0, 2), 16) || 0;
    const g = Number.parseInt(full.slice(2, 4), 16) || 0;
    const b = Number.parseInt(full.slice(4, 6), 16) || 0;
    const a = clamp(opacityPercent, 0, 100) / 100;
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
};

export function buildSubtitleCueStyle(
    prefs: SubtitlePreferences,
    baseFontPx: number,
): CSSProperties {
    const scaledSize = Math.max(9, Math.round(baseFontPx * (prefs.fontSizePercent / 100)));

    return {
        fontSize: `${scaledSize}px`,
        fontWeight: prefs.bold ? 600 : 400,
        color: '#ffffff',
        backgroundColor: hexToRgba('#000000', prefs.backgroundOpacity),
        textShadow: '0 1px 3px rgba(0,0,0,0.95)',
    };
}
