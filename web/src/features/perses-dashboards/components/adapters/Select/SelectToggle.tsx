import { setRef } from '@mui/material/utils';
import { MenuToggle, Spinner } from '@patternfly/react-core';
import type { MenuToggleElement } from '@patternfly/react-core';
import type { Ref } from 'react';
import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { SingleSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import { SelectInput } from '@/features/perses-dashboards/components/adapters/Select/SelectInput';
import type { useSelectState } from '@/features/perses-dashboards/components/adapters/Select/useSelectState';

import '@/features/perses-dashboards/components/adapters/Select/patternfly-select.css';

export type SelectState = ReturnType<typeof useSelectState>;
export const optionId = (id: string, value: string | number) =>
  `${id}-option-${typeof value}-${encodeURIComponent(String(value))}`;

export type SelectToggleProps = SingleSelectProps & {
  state: SelectState;
  id: string;
  toggleRef: Ref<MenuToggleElement>;
  controlRef: Ref<HTMLElement>;
};

/**
 * Renders the button or typeahead input used to open a select menu.
 */
export const SelectToggle = forwardRef<HTMLElement, SelectToggleProps>(function SelectToggle(
  { state, id, toggleRef, controlRef, ...props },
  ref,
) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const ariaLabel = props.label ? undefined : props['aria-label'];
  const labelledBy = props.label ? `${id}-label` : props['aria-labelledby'];
  const typeahead = props.searchable;
  const setControlRef = (element: HTMLElement | null) => {
    setRef(controlRef, element);
    setRef(ref, element);
  };
  const changeOpen = (event: React.MouseEvent<HTMLElement>) => {
    if (props.disabled) return;
    props.onClick?.(event);
    if (!event.defaultPrevented) state.changeOpen(!state.isOpen);
  };
  const content =
    (state.value === null || state.value === '') && props.placeholder !== undefined
      ? props.placeholder
      : (props.renderValue?.(state.value) ??
        (state.selectedItem
          ? (props.renderItem?.(state.selectedItem) ?? state.selectedItem.label)
          : state.text));

  return (
    <MenuToggle
      className="mcp-perses-select"
      ref={(element) => {
        setRef(toggleRef, element);
        if (!typeahead) setControlRef(element);
      }}
      id={typeahead ? undefined : id}
      isExpanded={state.isOpen}
      isDisabled={props.disabled}
      isFullWidth
      isInForm
      size={props.size === 'sm' || props.size === 'xs' ? 'sm' : 'default'}
      status={props.status === 'error' ? 'danger' : undefined}
      variant={typeahead ? 'typeahead' : 'default'}
      role={typeahead ? undefined : 'combobox'}
      aria-label={typeahead ? t('Toggle options') : ariaLabel}
      aria-labelledby={typeahead ? undefined : labelledBy}
      aria-haspopup="listbox"
      aria-controls={typeahead ? undefined : `${id}-list`}
      aria-activedescendant={
        !typeahead && state.isOpen && state.activeValue !== undefined
          ? optionId(id, state.activeValue)
          : undefined
      }
      aria-invalid={props.status === 'error' || undefined}
      aria-describedby={props['aria-describedby']}
      aria-busy={props.loading || undefined}
      badge={props.loading ? <Spinner size="sm" aria-label={t('Loading')} /> : undefined}
      onClick={changeOpen}
      onKeyDown={typeahead ? undefined : state.onInputKeyDown}
      onBlur={typeahead ? undefined : props.onBlur}
      onFocus={typeahead ? undefined : props.onFocus}
      autoFocus={!typeahead && props.autoFocus}
    >
      {props.searchable ? (
        <SelectInput {...props} ref={setControlRef} id={id} state={state} />
      ) : (
        content
      )}
    </MenuToggle>
  );
});
