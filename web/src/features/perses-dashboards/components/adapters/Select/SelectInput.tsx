import { TextInputGroup, TextInputGroupMain } from '@patternfly/react-core';
import type { ReactNode } from 'react';
import { forwardRef, useState } from 'react';

import type { PersesSelectProps } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';
import { SelectChips } from '@/features/perses-dashboards/components/adapters/Select/SelectChips';
import { optionId } from '@/features/perses-dashboards/components/adapters/Select/SelectToggle';
import type { SelectState } from '@/features/perses-dashboards/components/adapters/Select/SelectToggle';

export const SelectInput = forwardRef<
  HTMLInputElement,
  PersesSelectProps & {
    id: string;
    state: SelectState;
    focusControl: () => void;
    selectedContent: ReactNode;
  }
>(function SelectInput({ id, state, focusControl, selectedContent, ...props }, ref) {
  const [focused, setFocused] = useState(false);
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
        onBlur={(event) => {
          setFocused(false);
          props.onBlur?.(event);
        }}
        onFocus={(event) => {
          setFocused(true);
          props.onFocus?.(event);
        }}
      >
        {props.multiple &&
          (props.chips ? (
            <SelectChips
              {...props}
              state={state}
              expanded={state.isOpen || focused}
              focusControl={focusControl}
            />
          ) : (
            state.values.length > 0 && selectedContent
          ))}
      </TextInputGroupMain>
    </TextInputGroup>
  );
});
