import {
  Badge,
  Dropdown,
  DropdownList,
  HelperText,
  HelperTextItem,
  MenuToggle,
} from '@patternfly/react-core';
import menuToggleStyles from '@patternfly/react-styles/css/components/MenuToggle/menu-toggle';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDisableRulesAction } from '@/features/alert-management-api/pages/rules-page/hooks/useDisableRulesAction';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import {
  getGetAlertsQueryKey,
  getGetRulesQueryKey,
} from '@/shared/clients/alert-management-api/generated/api';

type RefreshState = 'noRefreshRequired' | 'refreshing' | 'refreshRequired';

const refreshMessages = {
  refreshing: 'Wait for alert rules to refresh.',
  refreshRequired: 'Refresh this page before using alert rule actions again.',
} as const satisfies Record<Exclude<RefreshState, 'noRefreshRequired'>, string>;

export function RuleActionsDropdown({
  selectedRuleIds,
  filteredRules,
  onRulesDisabled,
}: {
  selectedRuleIds: ReadonlySet<string>;
  filteredRules: readonly ManagedRule[];
  onRulesDisabled: (ids: ReadonlySet<string>) => void;
}) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const queryClient = useQueryClient();
  const refreshMessageId = useId();
  const [isOpen, setIsOpen] = useState(false);

  const [refreshState, setRefreshState] = useState<RefreshState>('noRefreshRequired');
  const areActionsBlocked = refreshState !== 'noRefreshRequired';
  const hasSelection = selectedRuleIds.size > 0;
  const canOpenActions = hasSelection && !areActionsBlocked;
  // Keep the toggle focusable so the dialog can restore focus during reconciliation.
  const isToggleNativelyDisabled = !hasSelection && !areActionsBlocked;

  const onRefreshAfterAction = async (uncertain: boolean) => {
    if (uncertain) {
      setRefreshState('refreshing');
    }
    const refreshed = await Promise.allSettled(
      [getGetRulesQueryKey(), getGetAlertsQueryKey()].map(async (queryKey) => {
        const query = uncertain ? queryClient.getQueryCache().find({ queryKey }) : undefined;
        // Invalidation resolves immediately for a paused refetch. Await the actual fetch
        // for reconciliation and let React Query handle rejection of its separate promise.
        const invalidation = queryClient.invalidateQueries({ queryKey }, { throwOnError: !query });
        await Promise.all([invalidation, query?.promise]);
        return query?.state.isInvalidated === false;
      }),
    );
    if (uncertain) {
      setRefreshState(
        refreshed.some((result) => result.status === 'rejected' || !result.value)
          ? 'refreshRequired'
          : 'noRefreshRequired',
      );
    }
  };

  const { DisableMenuItem, DisableDialog } = useDisableRulesAction({
    selectedRuleIds,
    filteredRules,
    onRulesDisabled,
    areActionsBlocked,
    onRefreshAfterAction,
  });

  if (!canOpenActions && isOpen) {
    setIsOpen(false);
  }

  return (
    <div>
      <Dropdown
        isOpen={isOpen}
        onOpenChange={(open) => setIsOpen(canOpenActions && open)}
        onSelect={() => setIsOpen(false)}
        popperProps={{ position: 'start' }}
        shouldFocusFirstItemOnOpen
        shouldFocusToggleOnSelect
        toggle={(ref) => (
          <MenuToggle
            ref={ref}
            variant="secondary"
            badge={hasSelection ? <Badge isRead>{selectedRuleIds.size}</Badge> : undefined}
            isExpanded={isOpen}
            isDisabled={isToggleNativelyDisabled}
            aria-disabled={areActionsBlocked || undefined}
            className={areActionsBlocked ? menuToggleStyles.modifiers.disabled : undefined}
            title={
              !hasSelection && !areActionsBlocked ? t('Select at least one alert rule.') : undefined
            }
            aria-describedby={areActionsBlocked ? refreshMessageId : undefined}
            aria-haspopup="menu"
            onClick={() => setIsOpen((open) => canOpenActions && !open)}
          >
            {t('Actions')}
          </MenuToggle>
        )}
      >
        <DropdownList>{DisableMenuItem}</DropdownList>
      </Dropdown>
      <HelperText id={refreshMessageId} isLiveRegion>
        {areActionsBlocked && <HelperTextItem>{t(refreshMessages[refreshState])}</HelperTextItem>}
      </HelperText>
      {DisableDialog}
    </div>
  );
}
