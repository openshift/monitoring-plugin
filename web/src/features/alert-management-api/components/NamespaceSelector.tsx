import { CubesIcon } from '@patternfly/react-icons';
import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';

import { AlertFilterSelect } from '@/features/alert-management-api/components/filters/AlertFilterSelect';

type NamespaceSelectorProps = Pick<
  ComponentProps<typeof AlertFilterSelect>,
  'isSingleSelect' | 'options' | 'selected' | 'onChange' | 'toggleProps'
> & { filterKey?: string };

export function NamespaceSelector({
  filterKey = 'namespace',
  isSingleSelect,
  ...selectionProps
}: NamespaceSelectorProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <AlertFilterSelect
      filterKey={filterKey}
      label={t('Namespace')}
      icon={<CubesIcon aria-hidden />}
      isSingleSelect={isSingleSelect}
      hideLabel={isSingleSelect}
      placeholder={isSingleSelect ? t('Select a namespace') : t('Select namespaces')}
      emptyHint={isSingleSelect ? undefined : t('Showing all namespaces')}
      emptyOptionsLabel={t('No namespaces found')}
      searchLabel={t('Search namespaces')}
      searchPlaceholder={t('Search namespaces...')}
      {...selectionProps}
    />
  );
}
