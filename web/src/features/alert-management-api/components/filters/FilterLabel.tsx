import { Button, Tooltip } from '@patternfly/react-core';
import { HelpIcon } from '@patternfly/react-icons';
import { useTranslation } from 'react-i18next';

type FilterLabelProps = {
  label: string;
  tooltip: string;
};

export function FilterLabel({ label, tooltip }: FilterLabelProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <div>
      <strong>{label}</strong>
      <Tooltip content={tooltip}>
        <Button
          variant="plain"
          size="sm"
          aria-label={t('Help for {{filter}}', { filter: label })}
          icon={<HelpIcon />}
        />
      </Tooltip>
    </div>
  );
}
