import type { SelectItemData, SelectValue } from '@perses-dev/components/next/primitives';
import type { KeyboardEvent } from 'react';
import { useState } from 'react';

import type { SingleSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase();

export function useSelectState(props: SingleSelectProps) {
  const [localValue, setLocalValue] = useState<SelectValue | null>(props.defaultValue ?? null);
  const [localOpen, setLocalOpen] = useState(props.defaultOpen ?? false);
  const [draft, setDraft] = useState<string | undefined>(
    props.searchable && (props.open ?? props.defaultOpen) ? props.defaultInputValue : undefined,
  );
  const [localActiveValue, setActiveValue] = useState<SelectValue>();
  const [cachedItem, setCachedItem] = useState<SelectItemData>();
  const value = props.value !== undefined ? props.value : localValue;
  const isOpen = props.open ?? localOpen;
  const items = props.items ?? [];
  const selectedItem =
    value === null
      ? undefined
      : (items.find((item) => item.value === value) ??
        (cachedItem?.value === value ? cachedItem : { value, label: String(value) }));
  if (selectedItem !== cachedItem) setCachedItem(selectedItem);
  const selectedLabel = selectedItem?.label ?? '';
  const text = props.searchable ? (props.inputValue ?? draft ?? selectedLabel) : selectedLabel;
  const query = props.searchable ? (props.inputValue ?? draft ?? '') : '';
  const visibleItems = items.filter((item) =>
    !query || !props.searchable || props.filter === null
      ? true
      : props.filter
        ? props.filter(item, query)
        : normalize(item.label).includes(normalize(query)),
  );
  const enabledValues = visibleItems.filter((item) => !item.disabled).map((item) => item.value);
  const activeValue =
    localActiveValue !== undefined && enabledValues.includes(localActiveValue)
      ? localActiveValue
      : undefined;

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
        props.onInputValueChange?.(props.inputValue !== undefined ? '' : resetLabel);
      }
    }
  };
  const selectValue = (selected: unknown) => {
    const item = visibleItems.find((option) => option.value === selected);
    if (!item || item.disabled || props.disabled || props.readOnly) return false;
    setLocalValue(item.value);
    props.onValueChange?.(item.value);
    changeOpen(false, item.label);
    return true;
  };
  const onInputKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    props.onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || props.disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!enabledValues.length) {
        if (!isOpen) changeOpen(true);
        return;
      }
      const index = enabledValues.findIndex((enabled) => enabled === activeValue);
      const next =
        event.key === 'ArrowDown'
          ? (index + 1) % enabledValues.length
          : (index <= 0 ? enabledValues.length : index) - 1;
      setActiveValue(enabledValues[next]);
      if (!isOpen) changeOpen(true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (isOpen && activeValue !== undefined) selectValue(activeValue);
      else if (!isOpen) changeOpen(true);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      if (isOpen) changeOpen(false);
    }
  };

  return {
    value,
    selectedItem,
    isOpen,
    text,
    visibleItems,
    activeValue,
    changeText,
    changeOpen,
    selectValue,
    onInputKeyDown,
  };
}
