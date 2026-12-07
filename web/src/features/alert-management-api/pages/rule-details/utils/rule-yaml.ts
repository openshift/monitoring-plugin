import { dump } from 'js-yaml';

import { formatRuleDuration } from '@/features/alert-management-api/pages/rule-details/utils/rule-duration';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { getRuleDisplayLabels } from '@/features/alert-management-api/utils/rule-labels';

const PLATFORM_SOURCE = 'platform';
const PLATFORM_ALERTING_RULE = { name: 'platform-alert-rules', namespace: 'openshift-monitoring' };
const GROUP_NAME_BY_SOURCE = {
  platform: 'platform-alert-rules',
  user: 'user-defined-rules',
} as const;

const toRuleEntry = (rule: ManagedRule, isPlatform: boolean) => {
  const labels = getRuleDisplayLabels(rule.labels);
  const annotations = rule.annotations ?? {};

  return {
    alert: rule.name,
    expr: rule.query,
    ...(rule.duration > 0 ? { for: formatRuleDuration(rule.duration) } : {}),
    // The AlertingRule CRD rule type has no keep_firing_for field.
    ...(!isPlatform && rule.keepFiringFor
      ? { keep_firing_for: formatRuleDuration(rule.keepFiringFor) }
      : {}),
    ...(Object.keys(labels).length > 0 ? { labels } : {}),
    ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
  };
};

/**
 * Whether the rule's owning resource is known. Platform rules always fall back
 * to the default AlertingRule; other sources need the reported PrometheusRule
 * name, otherwise the generated YAML has no metadata.name.
 */
export const isRuleResourceKnown = (rule: Pick<ManagedRule, 'source' | 'prometheusRuleName'>) =>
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
            rules: [toRuleEntry(rule, isPlatform)],
          },
        ],
      },
    },
    { noRefs: true, lineWidth: -1, sortKeys: false },
  );
};
