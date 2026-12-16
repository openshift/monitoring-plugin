import { FormGroup, TextInput } from '@patternfly/react-core';
import type { PersesComponents } from '@perses-dev/components/next';
import type { ChangeEvent, ComponentProps, CSSProperties, Ref } from 'react';
import { forwardRef, useId } from 'react';

type PersesTextFieldProps = ComponentProps<PersesComponents['TextField']>;

const labelStyle: CSSProperties = {
  display: 'inline-block',
  maxWidth: '20rem',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  verticalAlign: 'bottom',
};

/**
 * PatternFly implementation of the Perses `TextField`, used by text dashboard variables.
 */
export const PatternFlyTextField = forwardRef<
  HTMLInputElement | HTMLTextAreaElement,
  PersesTextFieldProps
>(function PatternFlyTextField(
  {
    label,
    width,
    status,
    onChange,
    title,
    value,
    placeholder,
    readOnly,
    disabled,
    onBlur,
    onKeyDown,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
  },
  ref,
) {
  const id = useId();

  const input = (
    <TextInput
      ref={ref as Ref<HTMLInputElement>}
      id={id}
      title={title}
      value={value as string | undefined}
      placeholder={placeholder}
      readOnlyVariant={readOnly ? 'default' : undefined}
      isDisabled={disabled}
      validated={status === 'error' ? 'error' : 'default'}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onChange={(event) => onChange?.(event as ChangeEvent<HTMLInputElement>)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    />
  );

  return (
    <div
      style={{
        minWidth: 'min-content',
        ...(typeof width === 'string' || typeof width === 'number' ? { width } : undefined),
      }}
    >
      {label ? (
        <FormGroup
          style={{ whiteSpace: 'nowrap' }}
          label={
            <span style={labelStyle} title={typeof label === 'string' ? label : undefined}>
              {label}
            </span>
          }
          fieldId={id}
        >
          {input}
        </FormGroup>
      ) : (
        input
      )}
    </div>
  );
});
