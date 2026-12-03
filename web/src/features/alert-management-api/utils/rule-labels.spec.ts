import { getRuleDisplayLabels } from '@/features/alert-management-api/utils/rule-labels';

it('removes alertname and OpenShift metadata labels from rule labels', () => {
  expect(
    getRuleDisplayLabels({
      alertname: 'HighCPU',
      openshift_io_alert_rule_id: 'rid_example',
      openshift_io_prometheus_rule_name: 'user-rules',
      openshift_io_alert_rule_component: 'etcd',
      severity: 'critical',
      team: 'platform',
    }),
  ).toEqual({ severity: 'critical', team: 'platform' });
});

it('returns no labels when the rule has none', () => {
  expect(getRuleDisplayLabels()).toEqual({});
  expect(getRuleDisplayLabels({})).toEqual({});
});
