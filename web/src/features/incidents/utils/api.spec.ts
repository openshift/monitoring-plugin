import { consoleFetchJSON, PrometheusResponse } from '@openshift-console/dynamic-plugin-sdk';
import type { Mock, MockedFunction } from 'vitest';

import { createAlertsQuery, fetchDataForIncidentsAndAlerts } from '@/features/incidents/utils/api';
import { fixtureTimeMs } from '@/shared/test-utils/fixture-time';
import { buildPrometheusUrl } from '@/shared/utils/utils';

// Mock the SDK
vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  PrometheusEndpoint: {
    QUERY_RANGE: 'api/v1/query_range',
  },
  consoleFetchJSON: vi.fn(),
}));

// Mock the global utils to avoid window access side effects
vi.mock('@/shared/utils/utils', () => ({
  getPrometheusBasePath: vi.fn(),
  buildPrometheusUrl: vi.fn(),
}));

describe('createAlertsQuery', () => {
  it('should create a valid alerts query', () => {
    const alertsQuery = createAlertsQuery([
      {
        src_alertname: 'test',
        src_severity: 'critical',
        src_namespace: 'test',
        src_silenced: 'false',
      },
      {
        src_alertname: 'test2',
        src_severity: 'warning',
        src_namespace: 'test2',
        src_silenced: 'false',
      },
      {
        src_alertname: 'test2',
        src_severity: 'warning',
        src_namespace: 'test2',
        src_silenced: 'true',
      },
    ]);
    expect(alertsQuery).toEqual([
      'ALERTS{alertname="test", severity="critical", namespace="test"} or ALERTS{alertname="test2", severity="warning", namespace="test2"}',
    ]);
  });
  it('should create valid alerts queries array', () => {
    const alertsQuery = createAlertsQuery(
      [
        {
          src_alertname: 'test',
          src_severity: 'critical',
          src_namespace: 'test',
          src_silenced: 'false',
        },
        {
          src_alertname: 'test2',
          src_severity: 'warning',
          src_namespace: 'test2',
          src_silenced: 'false',
        },
        {
          src_alertname: 'test2',
          src_severity: 'warning',
          src_namespace: 'test2',
          src_silenced: 'true',
        },
      ],
      100,
    );
    expect(alertsQuery).toEqual([
      'ALERTS{alertname="test", severity="critical", namespace="test"}',
      'ALERTS{alertname="test2", severity="warning", namespace="test2"}',
    ]);
  });
});

describe('fetchDataForIncidentsAndAlerts', () => {
  it('should fetch data for incidents and alerts', async () => {
    (buildPrometheusUrl as Mock).mockReturnValue('@/shared/mock/url');
    const now = fixtureTimeMs;

    const result1 = {
      metric: {
        alertname: 'test',
        severity: 'critical',
        namespace: 'test',
      },
      values: [
        [now - 1000, '1'],
        [now - 500, '2'],
      ] as [number, string][],
    };

    const result2 = {
      metric: {
        alertname: 'test2',
        severity: 'warning',
        namespace: 'test2',
      },
      values: [
        [now - 2000, '3'],
        [now - 1500, '4'],
      ] as [number, string][],
    };

    const mockPrometheusResponse1: PrometheusResponse = {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [result1],
      },
    };

    const mockPrometheusResponse2: PrometheusResponse = {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [result2],
      },
    };

    const mockConsoleFetchJSON = consoleFetchJSON as MockedFunction<typeof consoleFetchJSON>;
    mockConsoleFetchJSON
      .mockResolvedValueOnce(mockPrometheusResponse1)
      .mockResolvedValueOnce(mockPrometheusResponse2);

    const range = { endTime: now, duration: 86400000 };
    const customQuery = [
      'ALERTS{alertname="test", severity="critical", namespace="test"}',
      'ALERTS{alertname="test2", severity="warning", namespace="test2"}',
    ];
    const result = await fetchDataForIncidentsAndAlerts(mockConsoleFetchJSON, range, customQuery);
    expect(result).toEqual({
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [result1, result2],
      },
    });
    expect(mockConsoleFetchJSON).toHaveBeenCalledTimes(2);
  });
});
