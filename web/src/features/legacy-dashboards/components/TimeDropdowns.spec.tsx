/** @vitest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import {
  PollIntervalDropdown,
  TimespanDropdown,
} from '@/features/legacy-dashboards/components/TimeDropdowns';
import { daysOffset, fixtureTimeIso, toDate } from '@/shared/test-utils/fixture-time';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

const Query = () => {
  const { search } = useLocation();
  return <output data-testid="time-range-query-output">{search}</output>;
};
const queryParams = () =>
  new URLSearchParams(screen.getByTestId('time-range-query-output').textContent);

it('uses the shared timeRange and endTime query params', async () => {
  render(
    <MemoryRouter initialEntries={['/monitoring?timeRange=1800000']}>
      <QueryParamProvider adapter={ReactRouter7Adapter}>
        <TimespanDropdown />
        <Query />
      </QueryParamProvider>
    </MemoryRouter>,
  );

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Last 30 minutes' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Last 6 hours' })));
  expect(queryParams().get('timeRange')).toBe('21600000');

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Last 6 hours' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Custom time range' })));
  const fromDate = toDate(fixtureTimeIso);
  const endDate = toDate(daysOffset(1));
  fireEvent.change(screen.getByLabelText(/^From\b/), { target: { value: fromDate } });
  fireEvent.change(screen.getByLabelText(/^To\b/), { target: { value: endDate } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const params = queryParams();
  const fromMs = Date.parse(`${fromDate}T00:00:00`);
  const toMs = Date.parse(`${endDate}T23:59:00`);
  expect(Number(params.get('endTime')), 'The URL should contain the selected end time').toBe(toMs);
  expect(
    Number(params.get('timeRange')),
    'The URL should contain the selected range duration',
  ).toBe(toMs - fromMs);
});

it('sets the refreshInterval query param when selecting 15 seconds', async () => {
  render(
    <MemoryRouter initialEntries={['/monitoring?refreshInterval=60000&timeRange=1800000']}>
      <QueryParamProvider adapter={ReactRouter7Adapter}>
        <PollIntervalDropdown />
        <Query />
      </QueryParamProvider>
    </MemoryRouter>,
  );

  await act(async () => fireEvent.click(screen.getByRole('button', { name: '1 minute' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: '15 seconds' })));

  expect(queryParams().get('refreshInterval')).toBe('15000');
  expect(queryParams().get('timeRange')).toBe('1800000');
  expect(screen.getByRole('button', { name: '15 seconds' })).toBeDefined();
});
