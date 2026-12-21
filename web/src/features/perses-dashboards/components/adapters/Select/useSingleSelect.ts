import type { SelectItemData, SelectValue } from '@perses-dev/components/next/primitives';
import type { KeyboardEvent } from 'react';
import { useState } from 'react';

import type { SingleSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase();

export function useSingleSelect(props: SingleSelectProps) {
  const [localValue, setLocalValue] = useState(props.defaultValue ?? null);
  const [localOpen, setLocalOpen] = useState(props.defaultOpen ?? false);
  const [draft, setDraft] = useState<string | undefined>(
    props.defaultOpen && props.searchable ? props.defaultInputValue : undefined,
  );
  const [activeValue, setActiveValue] = useState<SelectValue | undefined>();
  const value = props.value !== undefined ? props.value : localValue;
  const isOpen = props.open ?? localOpen;
  const items = props.items ?? [];
  const selectedItem = items.find((item) => item.value === value);
  const [cachedItem, setCachedItem] = useState(selectedItem);
  if (selectedItem && (cachedItem?.value !== value || cachedItem?.label !== selectedItem.label)) {
    setCachedItem(selectedItem);
  }
  const selectedLabel =
    selectedItem?.label ?? (cachedItem?.value === value ? cachedItem.label : String(value ?? ''));
  const text = props.searchable ? (props.inputValue ?? draft ?? selectedLabel) : selectedLabel;
  const query = props.searchable ? (props.inputValue ?? draft ?? '') : '';
  const visibleItems = items.filter((item) =>
    !query || !props.searchable || props.filter === null
      ? true
      : props.filter
        ? props.filter(item, query)
        : normalize(item.label).includes(normalize(query)),
  );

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
        props.onInputValueChange?.(props.inputValue === undefined ? resetLabel : '');
      }
    }
  };
  const selectItem = (item: SelectItemData) => {
    if (props.disabled || props.readOnly || item.disabled) return;
    setLocalValue(item.value);
    props.onValueChange?.(item.value);
    changeOpen(false, item.label);
  };
  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    props.onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const enabled = visibleItems.filter((item) => !item.disabled);
      if (!enabled.length) {
        if (!isOpen) changeOpen(true);
        return;
      }
      const index = enabled.findIndex((item) => item.value === activeValue);
      const next =
        event.key === 'ArrowDown'
          ? (index + 1) % enabled.length
          : (index <= 0 ? enabled.length : index) - 1;
      setActiveValue(enabled[next]?.value);
      if (!isOpen) changeOpen(true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = visibleItems.find((option) => option.value === activeValue);
      if (isOpen && item) selectItem(item);
      else if (!isOpen) changeOpen(true);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      if (isOpen) changeOpen(false);
    }
  };

  return {
    value,
    isOpen,
    text,
    visibleItems,
    activeValue,
    changeText,
    changeOpen,
    selectItem,
    onInputKeyDown,
  };
}
