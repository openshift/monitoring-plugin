import type { Silence } from '@openshift-console/dynamic-plugin-sdk';
import { Label, LabelGroup } from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import { silenceMatcherEqualitySymbol } from '@/shared/utils/alerts/formatting';

export function SilenceMatchersList({ matchers }: { matchers?: Silence['matchers'] }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  if (!matchers?.length) {
    return <div>{t('No matchers')}</div>;
  }

  return (
    <LabelGroup numLabels={20}>
      {matchers.map(({ name, isEqual, isRegex, value }, i) => (
        <Label key={i}>
          <span>{name}</span>
          <span>{silenceMatcherEqualitySymbol(isEqual ?? true, isRegex)}</span>
          <span>{value}</span>
        </Label>
      ))}
    </LabelGroup>
  );
}
