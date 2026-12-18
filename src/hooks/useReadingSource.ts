import { useState } from 'react';
import { chooseSource, preference, type Format, type Source } from '../services/readingSources';

export function useReadingSource(kind: Format, id = '') {
    const [, update] = useState(0);
    return [preference(kind, id), (source: Source) => {
        chooseSource(kind, id, source);
        update(v => v + 1);
    }] as const;
}
