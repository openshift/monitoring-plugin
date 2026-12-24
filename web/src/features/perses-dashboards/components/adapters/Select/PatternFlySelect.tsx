import type { PersesComponents } from '@perses-dev/components/next';
import { defaultComponents } from '@perses-dev/components/next/primitives/defaults';
import type { ComponentProps } from 'react';
import { forwardRef } from 'react';

import { PatternFlyDataSelect } from '@/features/perses-dashboards/components/adapters/Select/PatternFlyDataSelect';

export type PersesSelectProps = ComponentProps<PersesComponents['Select']>;
export type SingleSelectProps = Extract<PersesSelectProps, { multiple?: false }>;
export type MultiSelectProps = Extract<PersesSelectProps, { multiple: true }>;

const DefaultSelect = defaultComponents.Select;

export const PatternFlySelect = forwardRef<HTMLElement, PersesSelectProps>(
  function PatternFlySelect(props, ref) {
    if (
      !props.items ||
      props.virtualized ||
      props.clearable ||
      props.helperText ||
      props.labelPlacement === 'inline' ||
      props.required ||
      props.form ||
      props.listHeader ||
      props.startElement ||
      props.endElement
    ) {
      return <DefaultSelect {...props} ref={ref} />;
    }

    return <PatternFlyDataSelect {...props} ref={ref} />;
  },
);
