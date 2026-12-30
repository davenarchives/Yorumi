import { useCallback, useEffect, useRef, useState } from 'react';
import type { TitleLanguage } from '../../../context/TitleLanguageContext';
import { useDebounce } from '../../../hooks/useDebounce';
import { searchApi, type SearchGroupStatus, type SearchPreviewItem } from '../api';

interface UseNavbarSearchOptions {
    activeTab: 'anime' | 'manga' | 'ln';
    language: TitleLanguage;
    enabled?: boolean;
}

export function useNavbarSearch({ activeTab, language, enabled = true }: UseNavbarSearchOptions) {
    const [searchQuery, setSearchQuery] = useState('');
    const [searchResults, setSearchResults] = useState<SearchPreviewItem[]>([]);
    const [isSearching, setIsSearching] = useState(false);
    const [searchStatus, setSearchStatus] = useState<SearchGroupStatus>('idle');
    const [retryNonce, setRetryNonce] = useState(0);
    const lastRetryNonceRef = useRef(0);
    const searchRequestIdRef = useRef(0);
    const debouncedSearchQuery = useDebounce(searchQuery, 260);

    const retrySearch = useCallback(() => {
        setRetryNonce((n) => n + 1);
    }, []);

    useEffect(() => {
        if (!enabled) {
            return;
        }
        const term = debouncedSearchQuery.trim();
        const requestId = ++searchRequestIdRef.current;
        const forceRefresh = retryNonce !== lastRetryNonceRef.current;
        lastRetryNonceRef.current = retryNonce;
        const controller = new AbortController();

        const run = async () => {
            if (term.length < 2) {
                setSearchResults([]);
                setSearchStatus('idle');
                setIsSearching(false);
                return;
            }

            const instant = searchApi.getInstantPreview(activeTab, term, language);
            if (instant.items.length > 0) {
                setSearchResults(instant.items);
                setSearchStatus('success');
                setIsSearching(false);
            } else {
                setSearchResults([]);
                setSearchStatus('loading');
                setIsSearching(true);
            }

            try {
                const outcome = await searchApi.searchGroupProgressive(activeTab, term, language, {
                    limit: 8,
                    forceRefresh,
                    signal: controller.signal,
                    instant,
                    onPartial: (partial) => {
                        if (requestId !== searchRequestIdRef.current) return;
                        if (partial.length > 0) {
                            setSearchResults(partial);
                            setSearchStatus('success');
                            setIsSearching(false);
                        }
                    },
                });
                if (requestId !== searchRequestIdRef.current) return;
                setSearchResults(outcome.items);
                setSearchStatus(outcome.status);
            } catch (error) {
                if (controller.signal.aborted) return;
                console.warn(`[Search] ${activeTab} preview failed for "${term}"`, error);
                if (requestId === searchRequestIdRef.current) {
                    setSearchStatus(
                        typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'error'
                    );
                }
            } finally {
                if (requestId === searchRequestIdRef.current) {
                    setIsSearching(false);
                }
            }
        };

        void run();

        return () => {
            controller.abort();
            if (searchRequestIdRef.current === requestId) {
                searchRequestIdRef.current += 1;
            }
        };
    }, [activeTab, debouncedSearchQuery, enabled, language, retryNonce]);

    return {
        searchQuery,
        debouncedSearchQuery,
        setSearchQuery,
        searchResults,
        setSearchResults,
        isSearching: enabled && isSearching,
        searchStatus,
        retrySearch,
    };
}
