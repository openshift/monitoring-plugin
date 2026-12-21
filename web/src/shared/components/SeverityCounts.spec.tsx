/** @vitest-environment jsdom */
import { Alert, AlertSeverity } from '@openshift-console/dynamic-plugin-sdk';
import { fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';

import translations from '@/../locales/en/plugin__monitoring-plugin.json';
import { SeverityCounts } from '@/shared/components/SeverityCounts';
import { createSdkAlerts } from '@/shared/test-utils/alert/fixtures/alerts';

const alertFixtures = createSdkAlerts();
const i18n = createInstance();
const namespace = 'plugin__monitoring-plugin';

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    defaultNS: namespace,
    resources: { en: { [namespace]: translations } },
  });
});

const mountCounts = (alerts: Alert[]) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SeverityCounts alerts={alerts} />
    </I18nextProvider>,
  );

describe('SeverityCounts', () => {
  it.each([
    { label: 'empty', alerts: [] },
    { label: 'undefined', alerts: undefined },
    { label: 'null', alerts: null },
  ])('renders a dash without badges for $label alerts', ({ alerts }) => {
    const { container } = mountCounts(alerts);
    expect(
      screen.getByText('-', { exact: true }),
      'Missing alerts should be represented by a dash',
    ).toBeDefined();
    expect(
      container.querySelectorAll('.pf-v6-c-label'),
      'Missing alerts should not render badges',
    ).toHaveLength(0);
  });

  it('groups alerts into badges ordered critical, warning, then info', () => {
    const { container } = mountCounts(alertFixtures);

    const criticalCount = alertFixtures.filter(
      ({ labels }) => labels.severity === AlertSeverity.Critical,
    ).length;
    const warningCount = alertFixtures.filter(
      ({ labels }) => labels.severity === AlertSeverity.Warning,
    ).length;
    const infoCount = alertFixtures.length - criticalCount - warningCount;

    const badges = container.querySelectorAll<HTMLElement>('.pf-v6-c-label');
    expect(badges, 'Each nonzero severity should have one badge').toHaveLength(3);
    for (const [index, { count, status }] of [
      { count: criticalCount, status: 'danger' },
      { count: warningCount, status: 'warning' },
      { count: infoCount, status: 'info' },
    ].entries()) {
      expect(badges[index].textContent, `Badge ${index} should show the ${status} count`).toBe(
        String(count),
      );
      expect(
        badges[index].classList.contains(`pf-m-${status}`),
        `Badge ${index} should use ${status} styling`,
      ).toBe(true);
    }
  });

  describe.each([
    { severity: AlertSeverity.Critical, label: 'Critical', status: 'danger' },
    { severity: AlertSeverity.Warning, label: 'Warning', status: 'warning' },
    { severity: AlertSeverity.Info, label: 'Info', status: 'info' },
  ])('$label alerts', ({ severity, label, status }) => {
    it.each([1, 2])(
      'renders only the nonzero badge with a tooltip for %i alerts',
      async (count) => {
        const { container } = mountCounts(
          alertFixtures.filter(({ labels }) => labels.severity === severity).slice(0, count),
        );
        const badges = container.querySelectorAll<HTMLElement>('.pf-v6-c-label');
        expect(badges, `Only the ${label} severity should have a badge`).toHaveLength(1);
        expect(badges[0].textContent, `The ${label} badge should show the alert count`).toBe(
          String(count),
        );
        expect(
          badges[0].classList.contains(`pf-m-${status}`),
          `The ${label} badge should use ${status} styling`,
        ).toBe(true);

        fireEvent.mouseEnter(badges[0]);
        const expectedText = `${count} ${label} ${count === 1 ? 'Alert' : 'Alerts'}`;
        expect(
          (await screen.findByRole('tooltip')).textContent,
          'The tooltip should use the correct severity and pluralization',
        ).toBe(expectedText);
      },
    );
  });

  it.each([AlertSeverity.None, 'unknown', '', undefined])(
    'counts severity %j as info',
    async (severity) => {
      const info = alertFixtures.find(({ labels }) => labels.severity === AlertSeverity.Info)!;
      const { container } = mountCounts([info, { ...info, labels: { ...info.labels, severity } }]);
      const badges = container.querySelectorAll<HTMLElement>('.pf-v6-c-label');
      expect(badges, 'Unknown and info severities should share one badge').toHaveLength(1);
      expect(badges[0].textContent, 'The info count should include the unknown severity').toBe('2');
      expect(
        badges[0].classList.contains('pf-m-info'),
        'Unknown severities should use info styling',
      ).toBe(true);

      fireEvent.mouseEnter(badges[0]);
      expect(
        (await screen.findByRole('tooltip')).textContent,
        'The tooltip should count unknown severities as info alerts',
      ).toBe('2 Info Alerts');
    },
  );
});
