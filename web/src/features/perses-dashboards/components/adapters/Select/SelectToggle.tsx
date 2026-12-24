import { setRef } from '@mui/material/utils';
import { Button, MenuToggle, Spinner } from '@patternfly/react-core';
import type { MenuToggleElement } from '@patternfly/react-core';
import type { Ref } from 'react';
import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { PersesSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import { SelectChips } from '@/features/perses-dashboards/components/adapters/Select/SelectChips';
import { SelectInput } from '@/features/perses-dashboards/components/adapters/Select/SelectInput';
import type { useSelectState } from '@/features/perses-dashboards/components/adapters/Select/useSelectState';
import { isSingleSelect } from '@/features/perses-dashboards/components/adapters/Select/useSelectValues';

import '@/features/perses-dashboards/components/adapters/Select/patternfly-select.css';

export type SelectState = ReturnType<typeof useSelectState>;
export const optionId = (id: string, value: string | number | symbol) =>
  typeof value === 'symbol'
    ? `${id}-select-all`
    : `${id}-option-${typeof value}-${encodeURIComponent(String(value))}`;

export type SelectToggleProps = PersesSelectProps & {
  state: SelectState;
  id: string;
  toggleRef: Ref<MenuToggleElement>;
  controlRef: Ref<HTMLElement>;
  focusControl: () => void;
};

/**
 * Renders the button or typeahead input used to open a select menu.
 */
export const SelectToggle = forwardRef<HTMLElement, SelectToggleProps>(function SelectToggle(
  { state, id, toggleRef, controlRef, focusControl, ...props },
  ref,
) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const ariaLabel = props.label ? undefined : props['aria-label'];
  const labelledBy = props.label ? `${id}-label` : props['aria-labelledby'];
  const typeahead = props.searchable || (props.multiple && props.chips);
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
    (state.values.length === 0 || (!props.multiple && state.value === '')) &&
    props.placeholder !== undefined
      ? props.placeholder
      : props.multiple === true
        ? (props.renderValue?.([...state.values]) ??
          state.selectedItems.map((item, index) => (
            <span key={`${typeof item.value}-${item.value}`}>
              {index > 0 && ', '}
              {props.renderItem?.(item) ?? item.label}
            </span>
          )))
        : isSingleSelect(props)
          ? (props.renderValue?.(state.value) ??
            (state.selectedItems[0]
              ? (props.renderItem?.(state.selectedItems[0]) ?? state.selectedItems[0].label)
              : state.text))
          : null;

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
        <SelectInput
          {...props}
          ref={setControlRef}
          id={id}
          state={state}
          focusControl={focusControl}
          selectedContent={content}
        />
      ) : props.multiple && props.chips ? (
        <div className="mcp-perses-select-content">
          <SelectChips
            {...props}
            state={state}
            expanded={state.isOpen}
            focusControl={focusControl}
          />
          <Button
            variant="plain"
            ref={setControlRef}
            id={id}
            role="combobox"
            aria-activedescendant={
              state.isOpen && state.activeValue !== undefined
                ? optionId(id, state.activeValue)
                : undefined
            }
            aria-label={ariaLabel}
            aria-labelledby={labelledBy}
            aria-expanded={state.isOpen}
            aria-controls={`${id}-list`}
            aria-haspopup="listbox"
            aria-busy={props.loading || undefined}
            aria-invalid={props.status === 'error' || undefined}
            aria-describedby={props['aria-describedby']}
            isDisabled={props.disabled}
            autoFocus={props.autoFocus}
            onClick={changeOpen}
            onKeyDown={state.onInputKeyDown}
            onBlur={props.onBlur}
            onFocus={props.onFocus}
          >
            {state.values.length === 0 ? props.placeholder : null}
          </Button>
        </div>
      ) : (
        content
      )}
    </MenuToggle>
  );
});
