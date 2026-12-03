import { ToggleGroup, ToggleGroupItem } from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import { FilterLabel } from '@/features/alert-management-api/components/filters/FilterLabel';

type ScopeFilterProps = {
  selected: string[];
  onChange: (scopes: string[]) => void;
  ariaLabel: string;
  label: string;
  tooltip: string;
};

export function ScopeFilter({ selected, onChange, ariaLabel, label, tooltip }: ScopeFilterProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const scopes = [
    { value: 'Cluster', label: t('Cluster') },
    { value: 'Namespace', label: t('Namespace') },
  ];

  return (
    <div>
      <FilterLabel label={label} tooltip={tooltip} />
      <ToggleGroup isCompact aria-label={ariaLabel}>
        <ToggleGroupItem
          text={t('All')}
          isSelected={selected.length === 0}
          onChange={() => onChange([])}
        />
        {scopes.map(({ value, label }) => (
          <ToggleGroupItem
            key={value}
            text={label}
            isSelected={selected.includes(value)}
            onChange={() => onChange([value])}
          />
        ))}
      </ToggleGroup>
    </div>
  );
}
