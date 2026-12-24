import { Label } from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import type { MultiSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import type { SelectState } from '@/features/perses-dashboards/components/adapters/Select/SelectToggle';

export function SelectChips({
  state,
  expanded,
  focusControl,
  ...props
}: MultiSelectProps & { state: SelectState; expanded: boolean; focusControl: () => void }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const limit = expanded
    ? state.values.length
    : Math.max(0, props.limitChips ?? state.values.length);
  const hiddenCount = Math.max(0, state.values.length - limit);
  return (
    <span className="mcp-perses-select-chips">
      {state.selectedItems.slice(0, limit).map((item) => (
        <Label
          key={`${typeof item.value}-${item.value}`}
          isCompact
          closeBtnAriaLabel={
            props.chipRemoveAriaLabel?.(item.label) ?? t('Remove {{label}}', { label: item.label })
          }
          closeBtnProps={{
            tabIndex: -1,
            onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
          }}
          onClose={
            props.disabled || props.readOnly
              ? undefined
              : (event) => {
                  event.stopPropagation();
                  if (state.removeValue(item.value)) focusControl();
                }
          }
        >
          {props.renderItem?.(item) ?? item.label}
        </Label>
      ))}
      {hiddenCount > 0 && (
        <span>
          <span aria-hidden="true">+{hiddenCount}</span>
          <span className="pf-v6-u-screen-reader">
            {props.moreChipsLabel?.(hiddenCount) ??
              t('{{remaining}} more selected', { remaining: hiddenCount })}
          </span>
        </span>
      )}
    </span>
  );
}
