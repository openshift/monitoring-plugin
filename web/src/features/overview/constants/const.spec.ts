import {
  ClusterServiceVersionGroupVersionKind,
  CSV_WATCH_RESOURCE,
  OLM_COPIED_FROM_LABEL,
} from '@/features/overview/constants/const';
import { isCopiedCSV } from '@/features/overview/utils/services-utils';

describe('CSV_WATCH_RESOURCE', () => {
  it('lists CSVs across the cluster', () => {
    expect(CSV_WATCH_RESOURCE).toMatchObject({
      isList: true,
      groupVersionKind: ClusterServiceVersionGroupVersionKind,
    });
    expect(CSV_WATCH_RESOURCE.namespace).toBeUndefined();
  });

  it('asks the API server to leave out the CSVs OLM copies into other namespaces', () => {
    expect(CSV_WATCH_RESOURCE.selector).toEqual({
      matchExpressions: [{ key: 'olm.copiedFrom', operator: 'DoesNotExist' }],
    });
  });

  it('excludes the same label the client-side copy filter checks', () => {
    expect(
      isCopiedCSV({ metadata: { labels: { [OLM_COPIED_FROM_LABEL]: 'openshift-logging' } } }),
    ).toBe(true);
  });
});
