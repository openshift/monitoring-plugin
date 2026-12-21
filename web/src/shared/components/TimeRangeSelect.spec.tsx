/** @vitest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { NumberParam, QueryParamProvider, useQueryParams } from 'use-query-params';

import { TimeRangeSelect } from '@/shared/components/TimeRangeSelect';
import { QueryParams } from '@/shared/constants/query-params';
import { TimeRangeParam } from '@/shared/constants/timespan';
import { daysOffset, fixtureTimeIso, toDate } from '@/shared/test-utils/fixture-time';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

const QUERY_PARAMS_TEST_ID = 'time-range-query-params';

const QueryParamsComponent = () => {
  const [params] = useQueryParams({
    [QueryParams.TimeRange]: TimeRangeParam,
    [QueryParams.EndTime]: NumberParam,
  });
  return <output data-testid={QUERY_PARAMS_TEST_ID}>{JSON.stringify(params)}</output>;
};

const getQueryParams = () =>
  JSON.parse(screen.getByTestId(QUERY_PARAMS_TEST_ID).textContent || '{}') as Record<
    string,
    number | undefined
  >;

const dateInputs = () =>
  screen.getAllByRole('textbox', { name: 'Date picker' }) as HTMLInputElement[];

const renderWithQueryParams = (initialEntry: string, children: ReactNode) =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <QueryParamProvider adapter={ReactRouter7Adapter}>{children}</QueryParamProvider>
    </MemoryRouter>,
  );

describe('shared time-range selector', () => {
  it('updates the shared time-range query params for presets', async () => {
    renderWithQueryParams(
      '/dashboard?timeRange=1800000',
      <>
        <TimeRangeSelect />
        <QueryParamsComponent />
      </>,
    );

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Last 30 minutes' })));
    expect(screen.queryByRole('option', { name: 'Last 4 hours' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Last 1 hour' })));
    const params = getQueryParams();
    expect(params[QueryParams.TimeRange]).toBe(3600000);
    expect(params[QueryParams.EndTime]).toBeUndefined();
  });

  it('applies a custom range to the shared time-range query params', async () => {
    renderWithQueryParams(
      '/dashboard',
      <>
        <TimeRangeSelect />
        <QueryParamsComponent />
      </>,
    );

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Last 30 minutes' })));
    await act(async () =>
      fireEvent.click(screen.getByRole('option', { name: 'Custom time range' })),
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    const [fromDate, endDate] = dateInputs();
    fireEvent.change(fromDate, {
      target: { value: toDate(fixtureTimeIso) },
    });
    fireEvent.change(endDate, {
      target: { value: toDate(daysOffset(1)) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    const params = getQueryParams();
    expect(params[QueryParams.TimeRange]).toBeGreaterThan(0);
    expect(params[QueryParams.EndTime]).toBeGreaterThan(0);
  });

  it('restores a custom range from the shared query params', async () => {
    const date = toDate(fixtureTimeIso);
    const endTimeMs = Date.parse(`${date}T12:00:00`);
    renderWithQueryParams(`/dashboard?timeRange=3600000&endTime=${endTimeMs}`, <TimeRangeSelect />);

    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Custom time range' })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole('option', { name: 'Custom time range' })),
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    const [fromDate, endDate] = dateInputs();
    expect(fromDate.value, 'The restored range should start on the selected date').toBe(date);
    expect(endDate.value, 'The restored range should end on the selected date').toBe(date);
  });
});
