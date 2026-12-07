/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { load } from 'js-yaml';

import { RuleYamlTab } from '@/features/alert-management-api/pages/rule-details/components/RuleYamlTab';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

type YamlDocument = { metadata: Record<string, string> };

it('warns and omits metadata.name when the owning PrometheusRule is unknown', () => {
  render(
    <RuleYamlTab
      rule={makeManagedRule({
        name: 'HighLatency',
        query: 'up == 0',
        duration: 0,
        source: 'user',
        labels: { severity: 'warning' },
        annotations: {},
      })}
    />,
  );

  expect(screen.getByText('Owning PrometheusRule unknown')).toBeDefined();
  const yaml = load(document.querySelector('code')!.textContent!) as YamlDocument;
  expect(yaml.metadata).toEqual({});
});

it('renders the owning resource without a warning when its name is known', () => {
  render(
    <RuleYamlTab
      rule={makeManagedRule({
        name: 'HighLatency',
        query: 'up == 0',
        duration: 0,
        source: 'user',
        labels: {
          openshift_io_prometheus_rule_name: 'user-rules',
          openshift_io_prometheus_rule_namespace: 'team-a',
        },
        annotations: {},
      })}
    />,
  );

  expect(screen.queryByText('Owning PrometheusRule unknown')).toBeNull();
  const yaml = load(document.querySelector('code')!.textContent!) as YamlDocument;
  expect(yaml.metadata).toEqual({ name: 'user-rules', namespace: 'team-a' });
});
