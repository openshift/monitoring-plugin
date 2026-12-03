import type { PrometheusLabels } from '@openshift-console/dynamic-plugin-sdk';

export const getRuleDisplayLabels = (labels?: PrometheusLabels): PrometheusLabels =>
  Object.fromEntries(
    Object.entries(labels ?? {}).filter(
      ([name]) => name !== 'alertname' && !name.startsWith('openshift_io_'),
    ),
  );
