import type { SelectValue } from '@perses-dev/components/next/primitives';
import type { KeyboardEvent } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { PersesSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import { useSelectValues } from '@/features/perses-dashboards/components/adapters/Select/useSelectValues';

export const selectAllValue = Symbol('select-all');

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase();

export function useSelectState(props: PersesSelectProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const selection = useSelectValues(props);
  const [localOpen, setLocalOpen] = useState(props.defaultOpen ?? false);
  const [draft, setDraft] = useState<string | undefined>(
    props.searchable && (props.multiple || (props.open ?? props.defaultOpen))
      ? props.defaultInputValue
      : undefined,
  );
  const [localActiveValue, setActiveValue] = useState<SelectValue | typeof selectAllValue>();
  const isOpen = props.open ?? localOpen;
  const items = props.items ?? [];
  const selectedLabel = selection.selectedItems.map((item) => item.label).join(', ');
  const text = props.searchable
    ? (props.inputValue ?? draft ?? (props.multiple ? '' : selectedLabel))
    : selectedLabel;
  const query = props.searchable ? (props.inputValue ?? draft ?? '') : '';
  const visibleItems = items.filter((item) =>
    !query || !props.searchable || props.filter === null
      ? true
      : props.filter
        ? props.filter(item, query)
        : normalize(item.label).includes(normalize(query)),
  );
  const enabledValues = visibleItems.filter((item) => !item.disabled).map((item) => item.value);
  const selectAllVisible = Boolean(props.multiple && props.selectAll && enabledValues.length);
  const navigableValues: (SelectValue | typeof selectAllValue)[] = selectAllVisible
    ? [selectAllValue, ...enabledValues]
    : enabledValues;
  const activeValue =
    localActiveValue !== undefined && navigableValues.includes(localActiveValue)
      ? localActiveValue
      : undefined;
  const allSelected =
    enabledValues.length > 0 && enabledValues.every((value) => selection.values.includes(value));
  const someSelected =
    !allSelected && enabledValues.some((value) => selection.values.includes(value));
  const allLabel =
    props.multiple && typeof props.selectAll === 'object' ? props.selectAll.label : undefined;
  const matching = query !== '';
  const selectAllLabel =
    typeof allLabel === 'function'
      ? allLabel({ matching })
      : (allLabel ?? (matching ? t('Select all matching') : t('Select all')));

  const changeText = (next: string) => {
    setDraft(next);
    if (props.searchable) props.onInputValueChange?.(next);
    setActiveValue(undefined);
  };
  const changeOpen = (next: boolean, resetLabel = selectedLabel) => {
    if (props.disabled) return;
    setLocalOpen(next);
    props.onOpenChange?.(next);
    if (!next) {
      setDraft(undefined);
      setActiveValue(undefined);
      if (props.searchable) {
        props.onInputValueChange?.(
          props.multiple || props.inputValue !== undefined ? '' : resetLabel,
        );
      }
    }
  };
  const selectValue = (value: unknown) => {
    if (value === selectAllValue && selectAllVisible) {
      const next = allSelected
        ? selection.values.filter((selected) => !enabledValues.includes(selected))
        : [
            ...selection.values,
            ...enabledValues.filter((item) => !selection.values.includes(item)),
          ];
      return selection.changeValues(next);
    }
    const item = visibleItems.find((option) => option.value === value);
    if (!item || item.disabled) return false;
    const next = props.multiple
      ? selection.values.includes(item.value)
        ? selection.values.filter((selected) => selected !== item.value)
        : [...selection.values, item.value]
      : [item.value];
    if (!selection.changeValues(next)) return false;
    if (!props.multiple) changeOpen(false, item.label);
    return true;
  };
  const onInputKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    props.onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || props.disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!navigableValues.length) {
        if (!isOpen) changeOpen(true);
        return;
      }
      const index = navigableValues.findIndex((value) => value === activeValue);
      const next =
        event.key === 'ArrowDown'
          ? (index + 1) % navigableValues.length
          : (index <= 0 ? navigableValues.length : index) - 1;
      setActiveValue(navigableValues[next]);
      if (!isOpen) changeOpen(true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (isOpen && activeValue !== undefined) selectValue(activeValue);
      else if (!isOpen) changeOpen(true);
    } else if (
      event.key === 'Backspace' &&
      props.multiple &&
      props.chips &&
      props.searchable &&
      text === '' &&
      selection.values.length > 0 &&
      !props.readOnly
    ) {
      event.preventDefault();
      selection.removeValue(selection.values[selection.values.length - 1]);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      if (isOpen) changeOpen(false);
    }
  };

  return {
    ...selection,
    isOpen,
    text,
    visibleItems,
    activeValue,
    changeText,
    changeOpen,
    selectValue,
    selectAllValue,
    selectAllVisible,
    selectAllLabel,
    allSelected,
    someSelected,
    onInputKeyDown,
  };
}
