import { FormGroup, Select, SelectList, SelectOption } from '@patternfly/react-core';
import { forwardRef, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { SingleSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import {
  optionId,
  SelectToggle,
} from '@/features/perses-dashboards/components/adapters/Select/SelectToggle';
import { useSelectState } from '@/features/perses-dashboards/components/adapters/Select/useSelectState';

export const PatternFlyDataSelect = forwardRef<HTMLElement, SingleSelectProps>(
  function PatternFlyDataSelect(props, ref) {
    const { t } = useTranslation(process.env.I18N_NAMESPACE);
    const generatedId = useId();
    const id = props.id ?? generatedId;
    const state = useSelectState(props);
    const controlRef = useRef<HTMLElement>(null);
    const focusControl = () => controlRef.current?.focus();
    const selectValue = (value: unknown) => {
      if (state.selectValue(value)) focusControl();
    };
    const control = (
      <Select
        isOpen={state.isOpen}
        selected={state.value}
        onOpenChange={state.changeOpen}
        variant={props.searchable ? 'typeahead' : 'default'}
        onOpenChangeKeys={[]}
        shouldFocusToggleOnSelect={false}
        onSelect={(_event, value) => selectValue(value)}
        onKeyDown={(event) => {
          props.onKeyDown?.(event);
          if (event.defaultPrevented || (event.key !== 'Escape' && event.key !== 'Tab')) return;
          state.changeOpen(false);
          if (event.key === 'Escape') {
            event.preventDefault();
            focusControl();
          }
        }}
        toggle={(toggleRef) => (
          <SelectToggle
            {...props}
            ref={ref}
            state={state}
            id={id}
            toggleRef={toggleRef}
            controlRef={controlRef}
          />
        )}
      >
        <SelectList id={`${id}-list`}>
          {state.visibleItems.length === 0 ? (
            <SelectOption isDisabled>
              {props.loading
                ? (props.loadingText ?? t('Loading'))
                : (props.emptyText ?? t('No results'))}
            </SelectOption>
          ) : (
            state.visibleItems.map((item) => (
              <SelectOption
                key={`${typeof item.value}-${item.value}`}
                id={optionId(id, item.value)}
                value={item.value}
                isDisabled={item.disabled}
                isSelected={state.value === item.value}
                isFocused={state.activeValue === item.value}
              >
                {props.renderItem?.(item) ?? item.label}
              </SelectOption>
            ))
          )}
        </SelectList>
        {props.loading && (
          <span role="status" className="pf-v6-u-screen-reader">
            {props.loadingText ?? t('Loading')}
          </span>
        )}
      </Select>
    );

    return (
      <div
        className={props.className}
        style={{
          ...props.style,
          ...(props.fullWidth ? { width: '100%' } : {}),
          ...(typeof props.width === 'string' || typeof props.width === 'number'
            ? { width: props.width }
            : {}),
        }}
      >
        {props.label ? (
          <FormGroup
            label={<span id={`${id}-label`}>{props.label}</span>}
            fieldId={id}
            style={{ whiteSpace: 'nowrap' }}
          >
            {control}
          </FormGroup>
        ) : (
          control
        )}
      </div>
    );
  },
);
