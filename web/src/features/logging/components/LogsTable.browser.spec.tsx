import type { ComponentProps, ReactNode } from 'react';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { LogsTable } from '@/features/logging/components/LogsTable';
import { QueryRangeResponse, Schema } from '@/features/logging/utils/logs-types';

// The virtualized table renders its rows inside the nearest scrollable parent
const ScrollContainer = ({ children }: { children?: ReactNode }) => (
  <div style={{ height: 600, overflow: 'auto' }}>{children}</div>
);

const stream = (id: string, timestampMs: number) => ({
  stream: { app: `app-${id}` },
  values: [[String(timestampMs * 1e6), `message ${id}`]],
});

const logs = (...streams: Array<ReturnType<typeof stream>>): QueryRangeResponse =>
  ({
    status: 'success',
    data: { resultType: 'streams', result: streams, stats: {} },
  }) as unknown as QueryRangeResponse;

const twoStreams = () => logs(stream('a', 3000), stream('b', 2000));

const table = (
  logsData: QueryRangeResponse,
  props: Partial<ComponentProps<typeof LogsTable>> = {},
) => <LogsTable logsData={logsData} schema={Schema.viaq} {...props} />;

const mount = (ui: ReactNode) => render(ui, { wrapper: ScrollContainer });

const logRow = (id: string) => page.getByRole('row').filter({ hasText: `message ${id}` });
const toggle = (id: string) => logRow(id).getByRole('button');
// The details row shows the stream labels, e.g. "app-a"
const details = (id: string) => page.getByText(`app-${id}`, { exact: true });

describe('LogsTable row expansion', () => {
  it('expands and collapses a row when its toggle is clicked', async () => {
    await mount(table(twoStreams()));
    await expect.element(toggle('a')).toHaveAttribute('aria-expanded', 'false');
    await expect.element(details('a')).not.toBeInTheDocument();

    await toggle('a').click();

    await expect.element(toggle('a')).toHaveAttribute('aria-expanded', 'true');
    await expect.element(details('a')).toBeVisible();
    await expect.element(logRow('a')).toHaveClass('lv-plugin__table__row--expanded');
    await expect
      .element(page.getByRole('row').filter({ hasText: 'app-a' }))
      .toHaveClass('lv-plugin__table__row--expanded-details');
    await expect.element(toggle('b')).toHaveAttribute('aria-expanded', 'false');
    await expect.element(logRow('b')).not.toHaveClass('lv-plugin__table__row--expanded');
    await expect.element(details('b')).not.toBeInTheDocument();

    await toggle('a').click();

    await expect.element(toggle('a')).toHaveAttribute('aria-expanded', 'false');
    await expect.element(details('a')).not.toBeInTheDocument();
    await expect.element(logRow('a')).not.toHaveClass('lv-plugin__table__row--expanded');
  });

  it('keeps several rows expanded at the same time', async () => {
    await mount(table(twoStreams()));

    await toggle('a').click();
    await toggle('b').click();

    await expect.element(details('a')).toBeVisible();
    await expect.element(details('b')).toBeVisible();
  });

  it('keeps expanded rows when new data has the same number of streams', async () => {
    const { rerender } = await mount(table(twoStreams()));
    await toggle('a').click();
    await expect.element(details('a')).toBeVisible();

    await rerender(table(twoStreams()));

    await expect.element(toggle('a')).toHaveAttribute('aria-expanded', 'true');
    await expect.element(details('a')).toBeVisible();
  });

  it('collapses all rows when the number of streams changes', async () => {
    const { rerender } = await mount(table(twoStreams()));
    await toggle('a').click();
    await expect.element(details('a')).toBeVisible();

    await rerender(table(logs(stream('a', 3000), stream('b', 2000), stream('c', 1000))));

    await expect.element(logRow('c')).toBeVisible();
    await expect.element(toggle('a')).toHaveAttribute('aria-expanded', 'false');
    await expect.element(details('a')).not.toBeInTheDocument();
  });

  it('collapses all rows on every data update while streaming', async () => {
    const { rerender } = await mount(table(twoStreams(), { isStreaming: true }));
    await toggle('a').click();
    await expect.element(details('a')).toBeVisible();

    await rerender(table(twoStreams(), { isStreaming: true }));

    await expect.element(toggle('a')).toHaveAttribute('aria-expanded', 'false');
    await expect.element(details('a')).not.toBeInTheDocument();
  });
});
