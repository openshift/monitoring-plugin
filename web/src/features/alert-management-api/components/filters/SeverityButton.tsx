import { Button, Tooltip } from '@patternfly/react-core';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { SeverityBadge, SeverityIcon } from '@/shared/components/SeverityBadge';
import { getSeverityColors } from '@/shared/utils/alerts/formatting';
import { startCase } from '@/shared/utils/strings';

type SeverityButtonProps = {
  severity: string;
  count?: number;
  isDimmed?: boolean;
  ariaLabel?: string;
  isPressed?: boolean;
  onClick: () => void;
};

export function SeverityButton({
  severity,
  count,
  isDimmed = false,
  ariaLabel,
  isPressed,
  onClick,
}: SeverityButtonProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const color = count !== undefined ? getSeverityColors(severity).textColor : undefined;

  return (
    <Tooltip content={t(startCase(severity)) + (count !== undefined ? `: ${count}` : '')}>
      <Button
        size="sm"
        variant="plain"
        hasNoPadding={count === undefined}
        style={
          {
            color,
            // the console react versions has rounded boarders for this component
            //  keep the plain-button hover squarish.
            '--pf-v6-c-button--m-plain--BorderRadius': 'var(--pf-t--global--border--radius--small)',
          } as CSSProperties
        }
        icon={
          count !== undefined ? (
            <SeverityIcon severity={severity} aria-hidden color={color} />
          ) : undefined
        }
        aria-label={ariaLabel ?? t('Filter {{severity}} alerts', { severity })}
        aria-pressed={isPressed}
        onClick={onClick}
      >
        {count ?? <SeverityBadge severity={severity} isDimmed={isDimmed} />}
      </Button>
    </Tooltip>
  );
}
