import { useCallback, useState } from 'react';

import { initialDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type { RuleDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';

export type DraftUpdate = <K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) => void;

export const useRuleDraft = () => {
  const [draft, setDraft] = useState<RuleDraft>(initialDraft);

  const update: DraftUpdate = useCallback((key, value) => {
    setDraft((current) => ({ ...current, [key]: value }));
  }, []);

  return { draft, update };
};
