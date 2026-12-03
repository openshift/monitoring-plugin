import { Button } from '@patternfly/react-core';
import { useState } from 'react';
import type { ComponentProps, FormEvent } from 'react';
import { page, userEvent } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { BulkActionDialog } from '@/features/alert-management-api/components/bulk-actions/BulkActionDialog';
import { ImpactedItemsSection } from '@/features/alert-management-api/components/bulk-actions/ImpactedItemsSection';

const bounds = (locator: Locator) => locator.element().getBoundingClientRect();

// Matches the viewport in vitest.browser.config.mts so tests that resize it don't leak.
afterEach(async () => {
  await page.viewport(1000, 660);
});

it('lays out the title, description, form, impacted items, and footer in order', async () => {
  const description = 'Changes apply to all selected items.';
  const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
  await render(
    <BulkActionDialog
      isOpen
      title="Edit labels"
      description={description}
      onClose={vi.fn()}
      body={
        <form id="edit-labels" aria-label="Labels" onSubmit={onSubmit}>
          <label htmlFor="label">Label</label>
          <input id="label" />
        </form>
      }
      items={
        <ImpactedItemsSection
          title="Impacted rules"
          items={['High CPU']}
          renderItem={(name) => <span key={name}>{name}</span>}
        />
      }
      actions={
        <Button type="submit" form="edit-labels">
          Apply labels
        </Button>
      }
    />,
  );

  const dialog = page.getByRole('dialog', { name: 'Edit labels' });
  const title = dialog.getByRole('heading', { name: 'Edit labels' });
  const details = dialog.getByText(description);
  const form = dialog.getByRole('form', { name: 'Labels' });
  const impacted = dialog.getByRole('region', { name: 'Impacted rules' });
  const apply = dialog.getByRole('button', { name: 'Apply labels' });
  const close = dialog.getByRole('button', { name: 'Close' });

  await expect
    .element(dialog, { message: 'The header description should be accessible from the dialog' })
    .toHaveAccessibleDescription(description);

  const sections = [
    [title, 'dialog title'],
    [details, 'description'],
    [form, 'form'],
    [impacted, 'impacted items section'],
    [apply, 'submit button'],
  ] as const;

  for (const [section, name] of sections) {
    await expect.element(section, { message: `The ${name} should be visible` }).toBeVisible();
  }

  const [titleBox, detailsBox, formBox, impactedBox, applyBox] = sections.map(([section]) =>
    bounds(section),
  );

  expect(titleBox.bottom, 'The title should be above the description').toBeLessThanOrEqual(
    detailsBox.top,
  );
  expect(detailsBox.bottom, 'The description should be above the form').toBeLessThanOrEqual(
    formBox.top,
  );
  expect(formBox.bottom, 'There should be a gap between the form and impacted items').toBeLessThan(
    impactedBox.top,
  );
  expect(impactedBox.bottom, 'Impacted items should be above the footer').toBeLessThanOrEqual(
    applyBox.top,
  );
  expect(
    bounds(close).left,
    'The close button should sit to the right of the title',
  ).toBeGreaterThanOrEqual(titleBox.right);

  await apply.click();
  expect(onSubmit, 'The footer button should submit the form once').toHaveBeenCalledTimes(1);
});

it('opens on request and closes from the header button or Escape', async () => {
  const onClose = vi.fn();
  function DialogExample() {
    const [isOpen, setIsOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setIsOpen(true)}>Open dialog</Button>
        <BulkActionDialog
          isOpen={isOpen}
          title="Expire silences"
          onClose={() => {
            onClose();
            setIsOpen(false);
          }}
          body="Selected silences will expire."
          actions={null}
        />
      </>
    );
  }

  await render(<DialogExample />);

  const dialog = page.getByRole('dialog', { name: 'Expire silences' });
  const open = page.getByRole('button', { name: 'Open dialog' });

  await expect
    .element(dialog, { message: 'The dialog should not be mounted before opening' })
    .not.toBeInTheDocument();

  await userEvent.keyboard('{Escape}');
  expect(onClose, 'Escape should do nothing while the dialog is closed').not.toHaveBeenCalled();

  await open.click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect
    .element(dialog, { message: 'The header close button should dismiss the dialog' })
    .not.toBeInTheDocument();

  await open.click();
  await expect
    .element(dialog, { message: 'The dialog should be visible after reopening' })
    .toBeVisible();
  await userEvent.keyboard('{Escape}');
  await expect
    .element(dialog, { message: 'Escape should dismiss the open dialog' })
    .not.toBeInTheDocument();
  expect(onClose, 'Each dismissal should call onClose once').toHaveBeenCalledTimes(2);
});

it('shows updated feedback in the live region above the body content', async () => {
  const dialog = (alert?: ComponentProps<typeof BulkActionDialog>['alert']) => (
    <BulkActionDialog
      isOpen
      title="Expire silences"
      onClose={vi.fn()}
      body={<p>Selected silences will expire.</p>}
      actions={null}
      alert={alert}
    />
  );

  const { rerender } = await render(dialog());

  const modal = page.getByRole('dialog', { name: 'Expire silences' });

  const getLiveRegion = () => modal.element().querySelector('[aria-live="polite"]');
  const liveRegion = getLiveRegion();
  await rerender(
    dialog({ variant: 'danger', title: 'Some silences did not expire', description: 'Try again.' }),
  );

  const error = modal.getByRole('heading', { name: /Some silences did not expire/ });
  const details = modal.getByText('Try again.');
  const body = modal.getByText('Selected silences will expire.');

  await expect.element(error, { message: 'The failure heading should be visible' }).toBeVisible();
  await expect
    .element(details, { message: 'The retry instructions should be visible' })
    .toBeVisible();
  await expect.element(body, { message: 'Feedback should not hide the body' }).toBeVisible();

  expect(liveRegion, 'The failure heading should be inside the live region').toContainElement(
    error.element(),
  );
  expect(liveRegion, 'The retry instructions should be inside the live region').toContainElement(
    details.element(),
  );
  expect(bounds(details).bottom, 'Feedback should appear above the body').toBeLessThanOrEqual(
    bounds(body).top,
  );

  await rerender(dialog({ variant: 'success', title: 'Silences expired' }));
  const success = modal.getByRole('heading', { name: /Silences expired/ });

  await expect
    .element(error, { message: 'Success feedback should replace the previous failure' })
    .not.toBeInTheDocument();
  await expect.element(success, { message: 'The success heading should be visible' }).toBeVisible();
  expect(liveRegion, 'The success heading should be inside the live region').toContainElement(
    success.element(),
  );
  expect(getLiveRegion(), 'The live region should stay mounted when feedback changes').toBe(
    liveRegion,
  );
});

it('keeps the footer usable and scrolls to new feedback on a narrow viewport', async () => {
  await page.viewport(375, 400);
  const items = Array.from({ length: 30 }, (_, index) => `Silence ${index + 1}`);
  const onClose = vi.fn();

  function DialogExample() {
    const [failed, setFailed] = useState(false);
    return (
      <BulkActionDialog
        isOpen
        title="Expire silences"
        onClose={onClose}
        alert={failed ? { variant: 'danger', title: 'Some silences did not expire' } : undefined}
        items={
          <ImpactedItemsSection
            title="Impacted silences"
            items={items}
            renderItem={(name) => <span key={name}>{name}</span>}
          />
        }
        actions={
          <>
            <Button variant="danger" onClick={() => setFailed(true)}>
              Expire
            </Button>
            <Button variant="link" onClick={onClose}>
              Cancel
            </Button>
          </>
        }
      />
    );
  }

  await render(<DialogExample />);

  const dialog = page.getByRole('dialog', { name: 'Expire silences' });
  const title = dialog.getByRole('heading', { name: 'Expire silences' });
  const expire = dialog.getByRole('button', { name: 'Expire', exact: true });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  const lastItem = dialog.getByText('Silence 30', { exact: true });

  await expect
    .element(title, { message: 'The title should be visible on a narrow viewport' })
    .toBeVisible();
  await expect
    .element(expire, { message: 'The Expire button should be visible before scrolling' })
    .toBeVisible();
  await expect
    .element(cancel, { message: 'The Cancel button should be visible before scrolling' })
    .toBeVisible();

  expect(
    bounds(dialog).left,
    'The dialog should fit within the left viewport edge',
  ).toBeGreaterThanOrEqual(0);
  expect(
    bounds(dialog).right,
    'The dialog should fit within the right viewport edge',
  ).toBeLessThanOrEqual(window.innerWidth);
  expect(bounds(lastItem).top, 'The last item should require scrolling to reach').toBeGreaterThan(
    bounds(expire).bottom,
  );

  lastItem.element().scrollIntoView({ block: 'nearest' });
  expect(
    bounds(title).top,
    'Scrolling the list should not push the title offscreen',
  ).toBeGreaterThanOrEqual(0);
  expect(
    bounds(lastItem).top,
    'The scrolled item should remain below the title',
  ).toBeGreaterThanOrEqual(bounds(title).bottom);
  expect(
    bounds(lastItem).bottom,
    'The scrolled item should not overlap the footer',
  ).toBeLessThanOrEqual(bounds(expire).top);
  expect(
    bounds(cancel).bottom,
    'The Cancel button should remain above the bottom viewport edge',
  ).toBeLessThanOrEqual(window.innerHeight);
  expect(
    bounds(cancel).right,
    'The Cancel button should stay within the dialog width',
  ).toBeLessThanOrEqual(bounds(dialog).right);

  await expire.click();
  const error = dialog.getByRole('heading', { name: /Some silences did not expire/ });
  await expect
    .element(error, { message: 'Submitting after scrolling should bring the error into view' })
    .toBeInViewport();
  await expect
    .element(expire, { message: 'Scrolling to the error should not move focus' })
    .toHaveFocus();

  await cancel.click();
  expect(onClose, 'Cancel should still dismiss the dialog after scrolling').toHaveBeenCalledTimes(
    1,
  );
});
