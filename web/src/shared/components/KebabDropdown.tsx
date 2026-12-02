import { Dropdown, DropdownList, MenuToggle, MenuToggleElement } from '@patternfly/react-core';
import { EllipsisVIcon } from '@patternfly/react-icons';
import type { FC, MouseEventHandler, ReactNode, Ref } from 'react';

import { DataTestIDs } from '@/shared/constants/data-test';
import { useBoolean } from '@/shared/hooks/useBoolean';

const KebabDropdown: FC<{
  dropdownItems: ReactNode;
  onMouseEnter?: MouseEventHandler;
  ariaLabel?: string;
}> = ({ dropdownItems, onMouseEnter, ariaLabel = 'Menu toggle' }) => {
  const {
    value: isOpen,
    toggle: toggleIsOpen,
    setTrue: setOpen,
    setFalse: setClosed,
  } = useBoolean();

  return (
    <Dropdown
      isOpen={isOpen}
      onSelect={setClosed}
      onOpenChange={(open: boolean) => (open ? setOpen() : setClosed())}
      popperProps={{ position: 'right' }}
      toggle={(toggleRef: Ref<MenuToggleElement>) => (
        <MenuToggle
          ref={toggleRef}
          aria-label={ariaLabel}
          data-test-id="kebab-button"
          data-test={DataTestIDs.KebabDropdownButton}
          variant="plain"
          onClick={toggleIsOpen}
          onMouseEnter={onMouseEnter}
          isExpanded={isOpen}
        >
          <EllipsisVIcon />
        </MenuToggle>
      )}
      shouldFocusToggleOnSelect
    >
      <DropdownList>{dropdownItems}</DropdownList>
    </Dropdown>
  );
};

export default KebabDropdown;
