import { buildCapability } from '@/features/overview/test-utils/fixtures';
import { CapabilityStatus } from '@/features/overview/types/types';
import { sortCapabilitiesByName } from '@/features/overview/utils/sort-capabilities';

const capabilities = [
  buildCapability({ id: 'monitoring', title: 'Monitoring', status: CapabilityStatus.Ready }),
  buildCapability({ id: 'logging', title: 'Logging', status: CapabilityStatus.NotSetUp }),
  buildCapability({ id: 'dashboards', title: 'Dashboards', status: CapabilityStatus.Ready }),
  buildCapability({
    id: 'tracing',
    title: 'Distributed tracing',
    status: CapabilityStatus.Partial,
  }),
];

const ids = (list: { id: string }[]) => list.map((c) => c.id);

describe('sortCapabilitiesByName', () => {
  it('sorts alphabetically by title regardless of status', () => {
    expect(ids(sortCapabilitiesByName(capabilities))).toEqual([
      'dashboards',
      'tracing',
      'logging',
      'monitoring',
    ]);
  });

  it('does not mutate the input', () => {
    const input = [...capabilities];
    sortCapabilitiesByName(input);
    expect(ids(input)).toEqual(ids(capabilities));
  });

  it('handles an empty list', () => {
    expect(sortCapabilitiesByName([])).toEqual([]);
  });
});
