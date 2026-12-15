import { page } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { PageWithSidepanel } from '@/features/alert-management-api/components/layout/PageWithSidepanel';
import KebabDropdown from '@/shared/components/KebabDropdown';

function centerYPx(locator: Locator) {
  const { top, height } = locator.element().getBoundingClientRect();
  return top + height / 2;
}

it('centers the title, actions menu, and close button on the same row', async () => {
  await render(
    <PageWithSidepanel
      isOpen
      onClose={vi.fn()}
      title="Silence details"
      headerActions={<KebabDropdown ariaLabel="Silence actions" dropdownItems={[]} />}
      panel={null}
    >
      Silences
    </PageWithSidepanel>,
  );
  const title = page.getByRole('heading', { name: 'Silence details' });
  const menu = page.getByRole('button', { name: 'Silence actions' });
  const close = page.getByRole('button', { name: 'Close panel' });

  for (const control of [menu, close]) {
    expect(
      Math.abs(centerYPx(control) - centerYPx(title)),
      'Header controls should be vertically centered with the title within one pixel',
    ).toBeLessThanOrEqual(1);
  }
});
