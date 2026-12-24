import type { PersesComponents } from '@perses-dev/components/next';
import { defaultComponents } from '@perses-dev/components/next/primitives/defaults';

import { PatternFlySelect } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import { PatternFlyTextField } from '@/features/perses-dashboards/components/adapters/TextField/PatternFlyTextField';

export const patternFlyComponents: PersesComponents = {
  ...defaultComponents,
  Select: PatternFlySelect,
  TextField: PatternFlyTextField,
};
