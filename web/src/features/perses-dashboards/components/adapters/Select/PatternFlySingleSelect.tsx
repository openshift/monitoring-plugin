import { FormGroup, Select, SelectList, SelectOption } from '@patternfly/react-core';
import { forwardRef, useId } from 'react';
import { useTranslation } from 'react-i18next';

import type { SingleSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import {
  optionId,
  SingleSelectToggle,
} from '@/features/perses-dashboards/components/adapters/Select/SingleSelectToggle';
import { useSingleSelect } from '@/features/perses-dashboards/components/adapters/Select/useSingleSelect';

export const PatternFlySingleSelect = forwardRef<HTMLElement, SingleSelectProps>(
  function PatternFlySingleSelect(props, ref) {
    const { t } = useTranslation(process.env.I18N_NAMESPACE);
    const generatedId = useId();
    const id = props.id ?? generatedId;
    const state = useSingleSelect(props);
    const control = (
      <Select
        isOpen={state.isOpen}
        selected={state.value}
        onOpenChange={state.changeOpen}
        variant={props.searchable ? 'typeahead' : 'default'}
        shouldFocusToggleOnSelect={!props.searchable}
        onSelect={(_event, value) => {
          const item = state.visibleItems.find((option) => option.value === value);
          if (item) state.selectItem(item);
        }}
        toggle={(toggleRef) => (
          <SingleSelectToggle {...props} ref={ref} state={state} id={id} toggleRef={toggleRef} />
        )}
      >
        <SelectList id={`${id}-list`}>
          {state.visibleItems.length === 0 ? (
            <SelectOption isDisabled>{props.emptyText ?? t('No results')}</SelectOption>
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
