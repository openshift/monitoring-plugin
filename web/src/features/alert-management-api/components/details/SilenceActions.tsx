import { SilenceStates } from '@openshift-console/dynamic-plugin-sdk';
import { DropdownItem, Tooltip } from '@patternfly/react-core';
import { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useHref, useLinkClickHandler } from 'react-router';

import type { ManagedSilence } from '@/features/alert-management-api/types/types';
import { getEditSilenceUrl } from '@/features/alert-management-api/utils/urls';
import KebabDropdown from '@/shared/components/KebabDropdown';

function EditSilenceItem({ silenceId, expired }: { silenceId: string; expired: boolean }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const editUrl = getEditSilenceUrl(silenceId);
  const href = useHref(editUrl);
  const onClick = useLinkClickHandler(editUrl, { state: { silenceCanGoBack: true } });

  return (
    <DropdownItem to={href} onClick={onClick}>
      {expired ? t('Recreate silence') : t('Edit silence')}
    </DropdownItem>
  );
}

export function SilenceActions({ silence }: { silence: ManagedSilence }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const expired = silence.status?.state === SilenceStates.Expired;
  const dropdownItems: ReactNode[] = [];
  if (silence.id) {
    dropdownItems.push(<EditSilenceItem key="edit" silenceId={silence.id} expired={expired} />);
  }
  if (!expired) {
    dropdownItems.push(
      <Tooltip key="expire" content={t('Expiring silences is not available yet')}>
        <DropdownItem isAriaDisabled>{t('Expire silence')}</DropdownItem>
      </Tooltip>,
    );
  }

  return (
    <KebabDropdown
      ariaLabel={t('Actions for {{name}}', { name: silence.name })}
      dropdownItems={dropdownItems}
      isDisabled={dropdownItems.length === 0}
    />
  );
}
