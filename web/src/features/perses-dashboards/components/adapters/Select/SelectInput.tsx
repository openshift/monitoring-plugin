import { TextInputGroup, TextInputGroupMain } from '@patternfly/react-core';
import { forwardRef } from 'react';

import type { SingleSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import { optionId } from '@/features/perses-dashboards/components/adapters/Select/SelectToggle';
import type { SelectState } from '@/features/perses-dashboards/components/adapters/Select/SelectToggle';

export const SelectInput = forwardRef<
  HTMLInputElement,
  SingleSelectProps & {
    id: string;
    state: SelectState;
  }
>(function SelectInput({ id, state, ...props }, ref) {
  return (
    <TextInputGroup isPlain isDisabled={props.disabled}>
      <TextInputGroupMain
        ref={ref}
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
        aria-label={props.label ? undefined : props['aria-label']}
        inputProps={{
          'aria-labelledby': props.label ? `${id}-label` : props['aria-labelledby'],
          'aria-invalid': props.status === 'error' || undefined,
          'aria-describedby': props['aria-describedby'],
          'aria-busy': props.loading || undefined,
          readOnly: props.readOnly,
          autoFocus: props.autoFocus,
          onKeyDown: state.onInputKeyDown,
          onClick: (event: React.MouseEvent<HTMLInputElement>) => {
            if (props.disabled) return;
            props.onClick?.(event);
            if (!event.defaultPrevented) state.changeOpen(true);
          },
        }}
        name={props.name}
        placeholder={typeof props.placeholder === 'string' ? props.placeholder : undefined}
        onChange={(_event, text) => {
          if (props.readOnly || props.disabled) return;
          state.changeText(text);
          if (!state.isOpen) state.changeOpen(true);
        }}
        onBlur={props.onBlur}
        onFocus={props.onFocus}
      />
    </TextInputGroup>
  );
});
