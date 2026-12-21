/** @vitest-environment jsdom */
import { SilenceStates } from '@openshift-console/dynamic-plugin-sdk';
import { render, screen } from '@testing-library/react';

import { SilenceStateWithTimestamp } from '@/shared/components/SilenceStateWithTimestamp';
import { minutesOffset } from '@/shared/test-utils/fixture-time';

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  GreenCheckCircleIcon: () => <svg data-testid="active-icon" />,
  Timestamp: ({ timestamp }: { timestamp: string }) => (
    <time dateTime={timestamp}>{timestamp}</time>
  ),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it.each([
  { state: SilenceStates.Active, label: 'Active', description: 'Ends', field: 'endsAt' },
  { state: SilenceStates.Pending, label: 'Pending', description: 'Starts', field: 'startsAt' },
  { state: SilenceStates.Expired, label: 'Expired', description: 'Expired', field: 'endsAt' },
] as const)(
  'reuses the legacy $label state with its $description timestamp',
  ({ state, label, description, field }) => {
    const silence = {
      id: 'silence',
      comment: '',
      createdBy: 'admin',
      startsAt: minutesOffset(-60),
      endsAt: minutesOffset(60),
      matchers: [],
      firingAlerts: [],
      status: { state },
    };
    const { container } = render(<SilenceStateWithTimestamp silence={silence} />);
    expect(
      screen.getAllByText(label, { exact: true })[0],
      `The ${label} state label should be visible`,
    ).toBeDefined();
    const timestamp = container.querySelector('time')!;
    expect(timestamp.getAttribute('datetime'), `The ${label} state should use ${field}`).toBe(
      silence[field],
    );
    expect(
      timestamp.parentElement?.textContent,
      `The timestamp should be described as ${description}`,
    ).toContain(description);
    expect(
      container.querySelector('svg'),
      `The ${label} state should include an icon`,
    ).not.toBeNull();
  },
);
