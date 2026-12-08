import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import SummaryStat, { SummaryStatProps } from '@/features/overview/components/summary/SummaryStat';
import { statusIcon } from '@/features/overview/test-utils/fixtures';
import { summaryStat } from '@/features/overview/test-utils/selectors';
import { DataTestIDs } from '@/shared/constants/data-test';

const mountStat = (props: Partial<SummaryStatProps> = {}) =>
  render(
    <SummaryStat statId="capabilities-ready" count="3/5" title="Capabilities ready" {...props} />,
  );

const loading = () =>
  page.getByTestId(`${DataTestIDs.OverviewPage.SummaryStatLoading}-capabilities-ready`);

describe('SummaryStat', () => {
  it('renders the label and count keyed by statId', async () => {
    await mountStat();
    await expect.element(summaryStat('capabilities-ready')).toBeVisible();
    await expect.element(page.getByText('Capabilities ready', { exact: true })).toBeVisible();
    await expect.element(summaryStat('capabilities-ready')).toMatchTextContent('3/5');
  });

  it('renders the footer when one is provided', async () => {
    await mountStat({ footer: 'Ready' });
    await expect.element(summaryStat('capabilities-ready')).toMatchTextContent('Ready');
  });

  it('places the label and count on one row, with the footer below', async () => {
    await mountStat({ footer: '2 installed' });
    const box = (text: string) =>
      page.getByText(text, { exact: true }).element().getBoundingClientRect();
    const label = box('Capabilities ready');
    const count = box('3/5');
    const footer = box('2 installed');
    expect(Math.abs(label.top + label.height / 2 - (count.top + count.height / 2))).toBeLessThan(4);
    expect(count.left).toBeGreaterThan(label.right);
    expect(footer.top).toBeGreaterThanOrEqual(Math.max(label.bottom, count.bottom) - 1);
  });

  it('tags the count and the error icon with test ids', async () => {
    await mountStat({ count: 12 });
    await expect
      .element(page.getByTestId(`${DataTestIDs.OverviewPage.SummaryStatCount}-capabilities-ready`))
      .toHaveTextContent('12');

    await mountStat({ statId: 'broken', error: 'Forbidden' });
    await expect
      .element(page.getByTestId(`${DataTestIDs.OverviewPage.SummaryStatError}-broken`))
      .toBeVisible();
  });

  it('omits the footer when none is provided', async () => {
    await mountStat();
    await expect.element(summaryStat('capabilities-ready')).toBeVisible();
    expect(summaryStat('capabilities-ready').element().querySelectorAll('small')).toHaveLength(0);
  });

  it.each([
    { status: 'success' as const, count: 7, footer: undefined },
    { status: 'danger' as const, count: 2, footer: 'Degraded' },
  ])('renders a $status status icon alongside the count', async ({ status, count, footer }) => {
    await mountStat({
      statId: 'component-health',
      title: 'Component health',
      status,
      count,
      footer,
    });
    const card = summaryStat('component-health');
    await expect
      .element(card.element().querySelector<HTMLElement>(statusIcon(status)))
      .toBeInTheDocument();
    await expect.element(card).toMatchTextContent(String(count));
    if (footer) await expect.element(card).toMatchTextContent(footer);
  });

  it('renders the count without an icon when no status is given', async () => {
    await mountStat({ count: 12 });
    const card = summaryStat('capabilities-ready');
    await expect
      .element(card.element().querySelector<HTMLElement>('.pf-v6-c-icon'))
      .not.toBeInTheDocument();
    await expect.element(card).toMatchTextContent('12');
  });

  it('renders a spinner instead of the count while loading', async () => {
    await mountStat({ loading: true, count: 42 });
    await expect.element(loading()).toBeVisible();
    await expect.element(summaryStat('capabilities-ready')).not.toMatchTextContent('42');
  });

  it('renders an error icon instead of the count, and keeps the title visible', async () => {
    await mountStat({ error: 'Secrets are forbidden', count: 42 });
    const card = summaryStat('capabilities-ready');
    await expect
      .element(card.element().querySelector<HTMLElement>(statusIcon('danger')))
      .toBeVisible();
    await expect.element(card).not.toMatchTextContent('42');
    await expect.element(page.getByText('Capabilities ready', { exact: true })).toBeVisible();
    await expect.element(loading()).not.toBeInTheDocument();
  });

  it('exposes the error message in a tooltip', async () => {
    await mountStat({ error: 'Secrets are forbidden' });
    const icon = summaryStat('capabilities-ready').element().querySelector(statusIcon('danger'));
    await page.elementLocator(icon).hover();
    await expect.element(page.getByRole('tooltip')).toHaveTextContent('Secrets are forbidden');
  });

  it('prefers the loading state over the error state', async () => {
    await mountStat({ loading: true, error: 'Secrets are forbidden' });
    await expect.element(loading()).toBeVisible();
    await expect
      .element(
        summaryStat('capabilities-ready')
          .element()
          .querySelector<HTMLElement>(statusIcon('danger')),
      )
      .not.toBeInTheDocument();
  });
});
