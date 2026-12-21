import { setRef } from '@mui/material/utils';
import { MenuToggle, TextInputGroup, TextInputGroupMain } from '@patternfly/react-core';
import type { MenuToggleElement } from '@patternfly/react-core';
import type { Ref } from 'react';
import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { SingleSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import type { useSingleSelect } from '@/features/perses-dashboards/components/adapters/Select/useSingleSelect';

import '@/features/perses-dashboards/components/adapters/Select/patternfly-select.css';

export type SingleSelectState = ReturnType<typeof useSingleSelect>;
export const optionId = (id: string, value: string | number) =>
  `${id}-option-${typeof value}-${encodeURIComponent(String(value))}`;

/**
 * Renders the button or typeahead input used to open a single-select menu.
 */
export const SingleSelectToggle = forwardRef<
  HTMLElement,
  SingleSelectProps & {
    state: SingleSelectState;
    id: string;
    toggleRef: Ref<MenuToggleElement>;
  }
>(function SingleSelectToggle({ state, id, toggleRef, ...props }, ref) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const ariaLabel = props.label ? undefined : props['aria-label'];
  const labelledBy = props.label ? `${id}-label` : props['aria-labelledby'];
  const selectedItem = props.items?.find((item) => item.value === state.value);

  return (
    <MenuToggle
      className="mcp-perses-select"
      ref={(element) => {
        setRef(toggleRef, element);
        if (!props.searchable) setRef(ref, element);
      }}
      id={props.searchable ? undefined : id}
      isExpanded={state.isOpen}
      isDisabled={props.disabled}
      isFullWidth
      isInForm
      size={props.size === 'sm' || props.size === 'xs' ? 'sm' : 'default'}
      status={props.status === 'error' ? 'danger' : undefined}
      variant={props.searchable ? 'typeahead' : 'default'}
      aria-label={props.searchable ? t('Toggle options') : ariaLabel}
      aria-labelledby={props.searchable ? undefined : labelledBy}
      aria-haspopup="listbox"
      aria-invalid={props.status === 'error' || undefined}
      aria-describedby={props['aria-describedby']}
      onClick={(event) => {
        if (props.disabled) return;
        props.onClick?.(event);
        if (!event.defaultPrevented) state.changeOpen(!state.isOpen);
      }}
      onKeyDown={props.searchable ? undefined : props.onKeyDown}
      onBlur={props.searchable ? undefined : props.onBlur}
      onFocus={props.searchable ? undefined : props.onFocus}
      autoFocus={!props.searchable && props.autoFocus}
    >
      {props.searchable ? (
        <TextInputGroup isPlain isDisabled={props.disabled}>
          <TextInputGroupMain
            ref={(element) => {
              if (typeof ref === 'function') ref(element);
              else if (ref) ref.current = element;
            }}
            inputId={id}
            value={state.text}
            role="combobox"
            isExpanded={state.isOpen}
            aria-controls={`${id}-list`}
            aria-activedescendant={
              state.isOpen && state.activeValue !== undefined
                ? optionId(id, state.activeValue)
                : undefined
            }
            aria-label={ariaLabel}
            inputProps={{
              'aria-labelledby': labelledBy,
              'aria-invalid': props.status === 'error' || undefined,
              'aria-describedby': props['aria-describedby'],
              readOnly: props.readOnly,
              autoFocus: props.autoFocus,
              onKeyDown: state.onInputKeyDown,
            }}
            name={props.name}
            placeholder={typeof props.placeholder === 'string' ? props.placeholder : undefined}
            onClick={() => state.changeOpen(true)}
            onChange={(_event, text) => {
              if (props.readOnly || props.disabled) return;
              state.changeText(text);
              if (!state.isOpen) state.changeOpen(true);
            }}
            onBlur={props.onBlur}
            onFocus={props.onFocus}
          />
        </TextInputGroup>
      ) : (
        (props.renderValue?.(state.value) ??
        (selectedItem
          ? (props.renderItem?.(selectedItem) ?? selectedItem.label)
          : state.value === null || state.value === ''
            ? props.placeholder
            : state.text))
      )}
    </MenuToggle>
  );
});
