import { Badge, Dropdown, DropdownList, MenuToggle } from '@patternfly/react-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDisableRulesAction } from '@/features/alert-management-api/pages/rules-page/hooks/useDisableRulesAction';
import type { ManagedRule } from '@/features/alert-management-api/types/types';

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
  const [isOpen, setIsOpen] = useState(false);
  const { DisableMenuItem, DisableDialog } = useDisableRulesAction(
    selectedRuleIds,
    filteredRules,
    onRulesDisabled,
  );
  const hasSelection = selectedRuleIds.size > 0;
  if (!hasSelection && isOpen) {
    setIsOpen(false);
  }

  return (
    <>
      <Dropdown
        isOpen={isOpen}
        onOpenChange={setIsOpen}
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
            isDisabled={!hasSelection}
            title={hasSelection ? undefined : t('Select at least one alert rule.')}
            aria-haspopup="menu"
            onClick={() => setIsOpen((open) => !open)}
          >
            {t('Actions')}
          </MenuToggle>
        )}
      >
        <DropdownList>{DisableMenuItem}</DropdownList>
      </Dropdown>
      {DisableDialog}
    </>
  );
}
