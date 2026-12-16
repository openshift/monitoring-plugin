import type { PersesComponents } from '@perses-dev/components/next';
import { defaultComponents } from '@perses-dev/components/next/primitives/defaults';

import { PatternFlyTextField } from '@/features/perses-dashboards/components/adapters/TextField/PatternFlyTextField';

export const patternFlyComponents: PersesComponents = {
  ...defaultComponents,
  TextField: PatternFlyTextField,
};
