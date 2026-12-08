import { DropdownItem } from '@patternfly/react-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DisableRulesDialog } from '@/features/alert-management-api/pages/rules-page/components/DisableRulesDialog';
import {
  getDisableSelection,
  MAX_BULK_DISABLE_RULES,
} from '@/features/alert-management-api/pages/rules-page/utils/disable-selection';
import type { DisableSelectionReason } from '@/features/alert-management-api/pages/rules-page/utils/disable-selection';
import type { ManagedRule } from '@/features/alert-management-api/types/types';

type DisableReason = DisableSelectionReason | 'refreshRequired';

const disableReasonMessages = {
  refreshRequired: 'Refresh this page before trying to disable alert rules again.',
  empty: 'Select at least one alert rule.',
  limit: 'Select no more than {{max}} alert rules.',
  unavailable: 'Some selected alert rules are no longer available. Reselect the rules to disable.',
  missingId: 'One or more selected alert rules do not have a valid management ID.',
  nonPlatform: 'Only platform alert rules can be disabled.',
  disabled: 'One or more selected alert rules are already disabled.',
  gitOps: 'GitOps-managed alert rules cannot be disabled here.',
} as const satisfies Record<DisableReason, string>;

// Use a hook to allow simple synced state between the menu item and the dialog
export function useDisableRulesAction(
  selectedRuleIds: ReadonlySet<string>,
  filteredRules: readonly ManagedRule[],
  onRulesDisabled: (ids: ReadonlySet<string>) => void,
) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [reviewedRules, setReviewedRules] = useState<ManagedRule[]>();
  const [refreshRequired, setRefreshRequired] = useState(false);
  const selection = getDisableSelection(selectedRuleIds, filteredRules);

  const disableReason = refreshRequired ? 'refreshRequired' : selection.errorReason;

  return {
    DisableMenuItem: (
      <DropdownItem
        description={t('Stop the rule from running and sending alerts.')}
        isAriaDisabled={!!disableReason}
        onClick={() => {
          if (!disableReason) {
            setReviewedRules(selection.rules);
          }
        }}
        tooltipProps={
          disableReason
            ? { content: t(disableReasonMessages[disableReason], { max: MAX_BULK_DISABLE_RULES }) }
            : undefined
        }
      >
        <strong>{t('Disable')}</strong>
      </DropdownItem>
    ),
    DisableDialog: reviewedRules && (
      <DisableRulesDialog
        rules={reviewedRules}
        isSelectionCurrent={
          !disableReason &&
          selectedRuleIds.size === reviewedRules.length &&
          reviewedRules.every(({ id }) => selectedRuleIds.has(id))
        }
        onRulesDisabled={onRulesDisabled}
        onRefreshRequired={() => setRefreshRequired(true)}
        onClose={() => setReviewedRules(undefined)}
      />
    ),
  };
}
