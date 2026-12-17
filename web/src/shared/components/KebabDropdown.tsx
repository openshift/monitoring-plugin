import {
  Dropdown,
  DropdownList,
  MenuToggle,
  MenuToggleElement,
  Tooltip,
} from '@patternfly/react-core';
import { EllipsisVIcon } from '@patternfly/react-icons';
import type { FC, MouseEventHandler, ReactElement, ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';

import { DataTestIDs } from '@/shared/constants/data-test';
import { useBoolean } from '@/shared/hooks/useBoolean';

const KebabDropdown: FC<{
  dropdownItems: ReactNode;
  onMouseEnter?: MouseEventHandler;
  ariaLabel?: string;
  isDisabled?: boolean;
}> = ({ dropdownItems, onMouseEnter, ariaLabel = 'Menu toggle', isDisabled }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const {
    value: isOpen,
    toggle: toggleIsOpen,
    setTrue: setOpen,
    setFalse: setClosed,
  } = useBoolean();

  const wrapper = (children: ReactElement) =>
    isDisabled ? (
      <Tooltip key="kebab-menu" content={t('No available actions')}>
        {children}
      </Tooltip>
    ) : (
      <>{children}</>
    );

  return (
    <Dropdown
      isOpen={isOpen}
      onSelect={setClosed}
      onOpenChange={(open: boolean) => (open ? setOpen() : setClosed())}
      popperProps={{ position: 'right' }}
      toggle={(toggleRef: Ref<MenuToggleElement>) =>
        wrapper(
          <MenuToggle
            ref={toggleRef}
            aria-label={ariaLabel}
            data-test-id="kebab-button"
            data-test={DataTestIDs.KebabDropdownButton}
            variant="plain"
            onClick={isDisabled ? undefined : toggleIsOpen}
            onMouseEnter={onMouseEnter}
            isExpanded={isOpen}
            aria-disabled={isDisabled}
          >
            <EllipsisVIcon />
          </MenuToggle>,
        )
      }
      shouldFocusToggleOnSelect
    >
      <DropdownList>{dropdownItems}</DropdownList>
    </Dropdown>
  );
};

export default KebabDropdown;
