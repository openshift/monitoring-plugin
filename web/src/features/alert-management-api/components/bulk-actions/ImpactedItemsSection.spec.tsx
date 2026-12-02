/** @vitest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react';

import { ImpactedItemsSection } from '@/features/alert-management-api/components/bulk-actions/ImpactedItemsSection';

it('renders a named list using the caller’s item renderer and preserves row state when reordered', () => {
  const items = [
    { id: '1', name: 'High CPU' },
    { id: '2', name: 'Disk full' },
  ];

  const section = (itemsToRender: typeof items) => (
    <ImpactedItemsSection
      title="Impacted rules"
      items={itemsToRender}
      renderItem={({ id, name }) => (
        <details key={id}>
          <summary>{name}</summary>
          <p>Rule {id}</p>
        </details>
      )}
    />
  );

  const { rerender } = render(section(items));

  const region = screen.getByRole('region', { name: 'Impacted rules' });

  const rows = () => within(within(region).getByRole('list')).getAllByRole('listitem');

  expect(
    rows().map((row) => within(row).getByText(/High CPU|Disk full/).textContent),
    'The custom rows should appear in the supplied order',
  ).toEqual(['High CPU', 'Disk full']);

  fireEvent.click(screen.getByText('High CPU'));
  rerender(section([items[1], items[0]]));

  expect(
    rows()[1].querySelector('details')?.open,
    'The expanded item should stay open after moving',
  ).toBe(true);
  expect(
    rows()[0].querySelector('details')?.open,
    'The other item should remain collapsed after moving',
  ).toBe(false);
});

it('accepts a different item type and hides the section when the selection is empty', () => {
  const section = (silenceIds: string[]) => (
    <ImpactedItemsSection
      title="Impacted silences"
      items={silenceIds}
      renderItem={(id) => <span key={id}>{id}</span>}
    />
  );

  const { rerender } = render(section(['silence-1']));
  expect(screen.getByRole('listitem').textContent, 'The section should render a string item').toBe(
    'silence-1',
  );

  rerender(section([]));
  expect(
    screen.queryByRole('region', { name: 'Impacted silences' }),
    'The section should be omitted when there are no items',
  ).toBeNull();
});
