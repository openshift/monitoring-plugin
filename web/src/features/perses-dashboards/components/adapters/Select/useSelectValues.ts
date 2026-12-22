import type { SelectItemData, SelectValue } from '@perses-dev/components/next/primitives';
import { useState } from 'react';

import type {
  PersesSelectProps,
  SingleSelectProps,
} from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';

export function isSingleSelect(props: PersesSelectProps): props is SingleSelectProps {
  return props.multiple !== true;
}

export function useSelectValues(props: PersesSelectProps) {
  const [localSingle, setLocalSingle] = useState<SelectValue | null>(
    isSingleSelect(props) ? (props.defaultValue ?? null) : null,
  );
  const [localMultiple, setLocalMultiple] = useState<readonly SelectValue[]>(
    isSingleSelect(props) ? [] : (props.defaultValue ?? []),
  );
  const value = isSingleSelect(props) && props.value !== undefined ? props.value : localSingle;
  const values: readonly SelectValue[] = isSingleSelect(props)
    ? value === null
      ? []
      : [value]
    : (props.value ?? localMultiple);
  const [cachedItems, setCachedItems] = useState<SelectItemData[]>([]);
  const selectedItems = values.map(
    (selected) =>
      props.items?.find((item) => item.value === selected) ??
      cachedItems.find((item) => item.value === selected) ?? {
        value: selected,
        label: String(selected),
      },
  );
  if (
    cachedItems.length !== selectedItems.length ||
    selectedItems.some((item, index) => item !== cachedItems[index])
  ) {
    setCachedItems(selectedItems);
  }

  const changeValues = (next: SelectValue[]) => {
    if (props.disabled || props.readOnly) return false;
    if (isSingleSelect(props)) {
      const nextValue = next[0] ?? null;
      setLocalSingle(nextValue);
      props.onValueChange?.(nextValue);
    } else {
      setLocalMultiple(next);
      props.onValueChange?.(next);
    }
    return true;
  };
  const removeValue = (removed: SelectValue) =>
    changeValues(values.filter((selected) => selected !== removed));

  return { value, values, selectedItems, changeValues, removeValue };
}
