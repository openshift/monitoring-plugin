import { dump } from 'js-yaml';

import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { getRuleDisplayLabels } from '@/features/alert-management-api/utils/rule-labels';
import { formatPrometheusDuration } from '@/shared/console/console-shared/src/datetime/prometheus';

const PLATFORM_SOURCE = 'platform';
const PLATFORM_ALERTING_RULE = { name: 'platform-alert-rules', namespace: 'openshift-monitoring' };
const GROUP_NAME_BY_SOURCE = {
  platform: 'platform-alert-rules',
  user: 'user-defined-rules',
} as const;

const toRuleEntry = (rule: ManagedRule) => {
  const labels = getRuleDisplayLabels(rule.labels);
  const annotations = rule.annotations ?? {};

  return {
    alert: rule.name,
    expr: rule.query,
    ...(rule.duration > 0 ? { for: formatPrometheusDuration(rule.duration * 1000) } : {}),
    ...(rule.keepFiringFor
      ? { keep_firing_for: formatPrometheusDuration(rule.keepFiringFor * 1000) }
      : {}),
    ...(Object.keys(labels).length > 0 ? { labels } : {}),
    ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
  };
};

/**
 * Whether the rule's owning resource is known well enough to render YAML.
 * Platform rules always fall back to the default AlertingRule; other sources
 * need the reported PrometheusRule name or the document has no metadata.name.
 */
export const canRenderRuleYaml = (rule: Pick<ManagedRule, 'source' | 'prometheusRuleName'>) =>
  rule.source === PLATFORM_SOURCE || !!rule.prometheusRuleName;

/**
 * Reconstructs the rule's owning resource as YAML. The API returns normalized
 * rules and group metadata rather than the resource text, so labels and
 * formatting may differ from the source file.
 */
export const toRuleYaml = (rule: ManagedRule): string => {
  const labels = rule.labels ?? {};
  const isPlatform = rule.source === PLATFORM_SOURCE;
  const metadata = isPlatform
    ? {
        name: labels.openshift_io_alerting_rule_name || PLATFORM_ALERTING_RULE.name,
        namespace: PLATFORM_ALERTING_RULE.namespace,
      }
    : {
        name: rule.prometheusRuleName,
        namespace: labels.openshift_io_prometheus_rule_namespace || rule.namespace,
      };

  return dump(
    {
      apiVersion: isPlatform ? 'monitoring.openshift.io/v1' : 'monitoring.coreos.com/v1',
      kind: isPlatform ? 'AlertingRule' : 'PrometheusRule',
      metadata: Object.fromEntries(Object.entries(metadata).filter(([, value]) => value)),
      spec: {
        groups: [
          {
            name: rule.groupName || GROUP_NAME_BY_SOURCE[isPlatform ? 'platform' : 'user'],
            rules: [toRuleEntry(rule)],
          },
        ],
      },
    },
    { noRefs: true, lineWidth: -1, sortKeys: false },
  );
};
