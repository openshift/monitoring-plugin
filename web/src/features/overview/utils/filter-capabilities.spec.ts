import {
  buildCapability,
  buildConfig,
  buildOperator,
} from '@/features/overview/test-utils/fixtures';
import { filterCapabilities } from '@/features/overview/utils/filter-capabilities';

const logging = buildCapability({
  id: 'logging',
  title: 'Logging',
  description: 'Query application, infrastructure, and audit logs.',
  requiredLabels: ['COO', 'Loki'],
  requiredOperators: [buildOperator({ id: 'loki-operator', title: 'Loki Operator' })],
  requiredConfigs: [buildConfig({ id: 'cluster-log-forwarder', title: 'ClusterLogForwarder CR' })],
});

const tracing = buildCapability({
  id: 'distributed-tracing',
  title: 'Distributed tracing',
  description: 'Collect and visualize traces.',
  requiredLabels: ['COO', 'Tempo'],
  requiredOperators: [buildOperator({ id: 'tempo-operator', title: 'Tempo Operator' })],
  requiredConfigs: [buildConfig({ id: 'tempo-stack', title: 'TempoStack CR' })],
});

const capabilities = [logging, tracing];
const ids = (query: string) => filterCapabilities(capabilities, query).map((c) => c.id);

describe('filterCapabilities', () => {
  it.each(['', '   '])('returns every capability for the blank query %j', (query) => {
    expect(filterCapabilities(capabilities, query)).toBe(capabilities);
  });

  it.each([
    ['title', 'tracing', ['distributed-tracing']],
    ['description', 'audit logs', ['logging']],
    ['required label', 'loki', ['logging']],
    ['required operator', 'tempo operator', ['distributed-tracing']],
    ['required configuration', 'clusterlogforwarder', ['logging']],
    ['a label shared by several capabilities', 'COO', ['logging', 'distributed-tracing']],
  ])('matches on %s', (_, query, expected) => {
    expect(ids(query)).toEqual(expected);
  });

  it('ignores case and surrounding whitespace', () => {
    expect(ids('  LoGgInG ')).toEqual(['logging']);
  });

  it('returns nothing when no field matches', () => {
    expect(ids('grafana')).toEqual([]);
  });
});
