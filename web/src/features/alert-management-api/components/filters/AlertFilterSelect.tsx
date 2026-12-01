import {
  Flex,
  HelperText,
  HelperTextItem,
  MenuSearch,
  MenuSearchInput,
  MenuToggle,
  SearchInput,
  Select,
  SelectList,
  SelectOption,
} from '@patternfly/react-core';
import type { MenuToggleProps } from '@patternfly/react-core';
import { ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AlertFilterLabel } from '@/features/alert-management-api/components/filters/AlertFilterLabel';
import { AlertFilterOption } from '@/features/alert-management-api/types/types';
import { DataTestIDs } from '@/shared/constants/data-test';

type Option = Omit<AlertFilterOption, 'count'> & { count?: number };

type SelectToggleProps = Pick<
  MenuToggleProps,
  'id' | 'isDisabled' | 'status' | 'aria-invalid' | 'aria-describedby'
> & { 'data-test'?: string };

// Display text is translated by the caller; option values remain unchanged.
type Props = {
  filterKey: string;
  label: string;
  hideLabel?: boolean;
  placeholder: string;
  options: Option[];
  renderOptionLabel?: (option: Option) => ReactNode;
  isSingleSelect?: boolean;
  selected: string[];
  onChange: (selected: string[]) => void;
  emptyHint?: string;
  icon?: ReactNode;
  emptyOptionsLabel?: string;
  labelTooltip?: string;
  searchLabel?: string;
  searchPlaceholder?: string;
  toggleProps?: SelectToggleProps;
};

export function AlertFilterSelect({
  filterKey,
  label,
  hideLabel = false,
  placeholder,
  options,
  renderOptionLabel,
  isSingleSelect = false,
  selected,
  onChange,
  emptyHint,
  icon,
  emptyOptionsLabel,
  labelTooltip,
  searchLabel,
  searchPlaceholder,
  toggleProps,
}: Props) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [isOpen, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selectedText =
    selected.length === 0
      ? placeholder
      : selected.length === 1
        ? (options.find((option) => option.value === selected[0])?.label ?? selected[0])
        : `${placeholder} (${selected.length})`;
  const visibleOptions = options.filter((option) =>
    option.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );

  const setOpenState = (open: boolean) => {
    setOpen(open);
    if (!open) setSearch('');
  };

  return (
    <Flex
      direction={{ default: 'column' }}
      alignItems={{ default: 'alignItemsStretch' }}
      spaceItems={{ default: 'spaceItemsSm' }}
    >
      {!hideLabel &&
        (labelTooltip ? (
          <AlertFilterLabel label={label} tooltip={labelTooltip} />
        ) : (
          <strong>{label}</strong>
        ))}
      <Select
        id={`${DataTestIDs.AlertManagementAPI.FilterSelectPrefix}-${filterKey}`}
        role={isSingleSelect ? 'listbox' : 'menu'}
        aria-label={label}
        isOpen={isOpen}
        selected={isSingleSelect ? selected[0] : selected}
        onOpenChange={setOpenState}
        onSelect={(_event, value) => {
          if (typeof value !== 'string') {
            return;
          }
          if (isSingleSelect) {
            if (value !== selected[0]) {
              onChange([value]);
            }
            setOpenState(false);
            return;
          }
          onChange(
            selected.includes(value)
              ? selected.filter((selectedValue) => selectedValue !== value)
              : [...selected, value],
          );
        }}
        toggle={(toggleRef) => (
          <MenuToggle
            {...toggleProps}
            ref={toggleRef}
            aria-haspopup={isSingleSelect ? 'listbox' : 'menu'}
            isExpanded={isOpen}
            isFullWidth
            isInForm
            icon={icon}
            onClick={() => setOpenState(!isOpen)}
          >
            {selectedText}
          </MenuToggle>
        )}
        shouldFocusToggleOnSelect
      >
        {searchLabel && (
          <MenuSearch>
            <MenuSearchInput>
              <SearchInput
                ref={
                  isSingleSelect
                    ? (input: HTMLInputElement | null) => {
                        input?.focus();
                      }
                    : undefined
                }
                id={`${DataTestIDs.AlertManagementAPI.FilterSearchInputPrefix}-${filterKey}`}
                aria-label={searchLabel}
                placeholder={searchPlaceholder ?? searchLabel}
                resetButtonLabel={t('Reset')}
                value={search}
                onChange={(_event, value) => setSearch(value)}
                onClear={() => setSearch('')}
              />
            </MenuSearchInput>
          </MenuSearch>
        )}
        <SelectList>
          {visibleOptions.length === 0 ? (
            <SelectOption isDisabled>
              {emptyOptionsLabel ?? t('No filter options found')}
            </SelectOption>
          ) : (
            visibleOptions.map((option) => (
              <SelectOption
                key={option.value}
                value={option.value}
                hasCheckbox={!isSingleSelect}
                isSelected={selected.includes(option.value)}
              >
                {renderOptionLabel ? renderOptionLabel(option) : option.label}
                {option.count !== undefined && ` (${option.count})`}
              </SelectOption>
            ))
          )}
        </SelectList>
      </Select>
      {emptyHint && selected.length === 0 && (
        <HelperText>
          <HelperTextItem>
            <em style={{ color: 'var(--pf-t--global--text--color--subtle)' }}>{emptyHint}</em>
          </HelperTextItem>
        </HelperText>
      )}
    </Flex>
  );
}
