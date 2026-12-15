import type { Silence } from '@openshift-console/dynamic-plugin-sdk';

import type { ManagedSilence } from '@/features/alert-management-api/types/types';
import { getSilenceName } from '@/shared/utils/alerts/formatting';

export function toManagedSilence(silence: Silence): ManagedSilence {
  const normalized = {
    ...silence,
    matchers: silence.matchers.map((matcher) => ({
      ...matcher,
      isEqual: matcher.isEqual ?? true,
    })),
  };

  return {
    ...normalized,
    name: getSilenceName(normalized),
    firingAlerts: silence.firingAlerts ?? [],
  };
}
