// Keep in sync with scripts/cluster/components/alert-fixtures/resources/prometheus-rules.yaml.
export const FIXTURE_NAMESPACE = 'monitoring-plugin-e2e';

export const FixtureAlert = {
  SilenceLifecycle: 'E2ESilenceLifecycle',
  SilenceFromRule: 'E2ESilenceFromRule',
  AlertToMetrics: 'E2EAlertToMetrics',
} as const;

export type FixtureAlertName = (typeof FixtureAlert)[keyof typeof FixtureAlert];
