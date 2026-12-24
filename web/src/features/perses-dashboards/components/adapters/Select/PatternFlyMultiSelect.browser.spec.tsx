import type { SelectValue } from '@perses-dev/components/next/primitives';
import { useState } from 'react';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { PatternFlySelect } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';

const items = [
  { value: 'prometheus', label: 'Prometheus' },
  { value: 'kubelet', label: 'Kubelet' },
  { value: 'disabled', label: 'Disabled', disabled: true },
];

describe('PatternFly multi-select', () => {
  it.each([true, false])(
    'pads chips away from the outline when searchable=%s',
    async (searchable) => {
      const screen = await render(
        <PatternFlySelect
          label="Job"
          multiple
          chips
          searchable={searchable}
          virtualized={false}
          items={items}
          value={['prometheus', 'kubelet']}
          size="sm"
        />,
      );
      const trigger = screen.getByRole('combobox', { name: 'Job', exact: true }).element();
      const control = trigger.closest('.pf-v6-c-menu-toggle');
      const chips = control?.querySelector('.mcp-perses-select-chips');
      if (!control || !chips) throw new Error('Expected chips inside a PatternFly menu toggle');
      const spacing = parseFloat(getComputedStyle(chips).paddingInlineStart);
      expect(spacing).toBeGreaterThan(0);
      const bounds = control.getBoundingClientRect();
      for (const label of chips.querySelectorAll('.pf-v6-c-label')) {
        const chipBounds = label.getBoundingClientRect();
        expect(chipBounds.left - bounds.left).toBeGreaterThanOrEqual(spacing);
        expect(chipBounds.top - bounds.top).toBeGreaterThanOrEqual(spacing);
        expect(bounds.bottom - chipBounds.bottom).toBeGreaterThanOrEqual(spacing);
      }
    },
  );

  it.each([180, 320])('keeps chips and the arrow inside a %spx control', async (width) => {
    const screen = await render(
      <PatternFlySelect
        label="Job"
        multiple
        chips
        searchable
        size={width === 180 ? 'sm' : 'md'}
        width={width}
        items={[
          { value: 'one', label: 'a-long-selected-job-name' },
          { value: 'two', label: 'another-long-selected-job-name' },
        ]}
        value={['one', 'two']}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' }).element();
    const arrow = screen.getByRole('button', { name: 'Toggle options' }).element();
    const control = input.closest('.pf-v6-c-menu-toggle');
    if (!control) throw new Error('Expected a PatternFly menu toggle');
    const bounds = control.getBoundingClientRect();
    expect(Math.round(bounds.width)).toBe(width);
    expect(Math.round(input.getBoundingClientRect().right)).toBeLessThanOrEqual(
      Math.round(arrow.getBoundingClientRect().left),
    );
    expect(Math.round(arrow.getBoundingClientRect().right)).toBeLessThanOrEqual(
      Math.round(bounds.right),
    );
    for (const label of control.querySelectorAll('.pf-v6-c-label')) {
      expect(Math.round(label.getBoundingClientRect().right)).toBeLessThanOrEqual(
        Math.round(arrow.getBoundingClientRect().left),
      );
    }
  });

  it('updates controlled selections, filters, and keeps focus and the menu open', async () => {
    function ControlledSelect() {
      const [value, setValue] = useState<SelectValue[]>([]);
      const [inputValue, setInputValue] = useState('');
      return (
        <PatternFlySelect
          label="Job"
          multiple
          chips
          searchable
          items={items}
          value={value}
          onValueChange={setValue}
          inputValue={inputValue}
          onInputValueChange={setInputValue}
        />
      );
    }
    const screen = await render(<ControlledSelect />);
    const input = screen.getByRole('combobox', { name: 'Job' });
    await input.fill('kube');
    await expect
      .element(screen.getByRole('checkbox', { name: 'Prometheus' }))
      .not.toBeInTheDocument();
    const kubelet = screen.getByRole('checkbox', { name: 'Kubelet' });
    await kubelet.click();
    await expect.element(kubelet).toBeChecked();
    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue('kube');
    await expect.element(screen.getByRole('listbox')).toBeVisible();
    await kubelet.click();
    await expect.element(kubelet).not.toBeChecked();
    await userEvent.keyboard('{Escape}');
    await expect.element(input).toHaveValue('');
  });

  it('selects and deselects matching enabled options without dropping hidden selections', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        label="Job"
        multiple
        searchable
        selectAll
        items={items}
        defaultValue={['prometheus', 'disabled', 'outside']}
        onValueChange={onValueChange}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    await input.fill('kube');
    const all = screen.getByRole('checkbox', { name: 'Select all matching' });
    await all.click();
    expect(onValueChange).toHaveBeenLastCalledWith([
      'prometheus',
      'disabled',
      'outside',
      'kubelet',
    ]);
    await expect.element(all).toBeChecked();
    await all.click();
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus', 'disabled', 'outside']);
    await expect.element(input).toHaveFocus();
  });

  it('makes select-all keyboard reachable and never emits its internal value', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        label="Job"
        multiple
        searchable
        selectAll={{ label: ({ matching }) => (matching ? 'Matching jobs' : 'All jobs') }}
        items={items}
        defaultValue={['prometheus']}
        onValueChange={onValueChange}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    await input.click();
    await expect.element(screen.getByRole('checkbox', { name: 'All jobs' })).toBePartiallyChecked();
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus', 'kubelet']);
    await expect.element(screen.getByRole('checkbox', { name: 'All jobs' })).toBeChecked();
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onValueChange).toHaveBeenLastCalledWith(['kubelet']);
    const activeId = input.element().getAttribute('aria-activedescendant');
    expect(activeId).toBeTruthy();
    expect(activeId && document.getElementById(activeId)).not.toBeNull();
  });

  it('limits chips until input focus, removes a chip, and collapses again after blur', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <>
        <button type="button">Outside</button>
        <PatternFlySelect
          label="Job"
          multiple
          chips
          searchable
          items={items}
          defaultValue={['prometheus', 'kubelet', 'disabled']}
          limitChips={1}
          onValueChange={onValueChange}
          chipRemoveAriaLabel={(label) => `Delete ${label}`}
          moreChipsLabel={(count) => `${count} hidden jobs`}
        />
      </>,
    );
    await expect.element(screen.getByText('+2')).toBeVisible();
    const input = screen.getByRole('combobox', { name: 'Job' });
    await input.click();
    await expect.element(screen.getByText('+2')).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Delete Kubelet' }).click();
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus', 'disabled']);
    await expect.element(input).toHaveFocus();
    await screen.getByRole('button', { name: 'Outside' }).click();
    await expect.element(screen.getByText('+1')).toBeVisible();
    await expect.element(screen.getByRole('listbox')).not.toBeInTheDocument();
  });

  it('preserves uncontrolled selections and cached chip labels during an options refresh', async () => {
    function RefreshingSelect() {
      const [loading, setLoading] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setLoading(!loading)}>
            Refresh
          </button>
          <PatternFlySelect
            label="Job"
            multiple
            chips
            searchable
            items={loading ? [] : items}
            loading={loading}
            loadingText="Refreshing jobs"
          />
        </>
      );
    }
    const screen = await render(<RefreshingSelect />);
    const input = screen.getByRole('combobox', { name: 'Job' });
    const element = input.element();
    await input.click();
    await screen.getByRole('checkbox', { name: 'Kubelet' }).click();
    await screen.getByRole('button', { name: 'Refresh' }).click();
    expect(input.element()).toBe(element);
    await expect.element(input).toHaveAttribute('aria-busy', 'true');
    await expect.element(screen.getByRole('button', { name: 'Remove Kubelet' })).toBeVisible();
    await input.click();
    await expect.element(screen.getByRole('listbox')).toHaveTextContent('Refreshing jobs');
    await expect.element(screen.getByRole('status')).toHaveTextContent('Refreshing jobs');
    await screen.getByRole('button', { name: 'Refresh' }).click();
    await input.click();
    await expect.element(screen.getByRole('checkbox', { name: 'Kubelet' })).toBeChecked();
    await expect.element(input).not.toHaveAttribute('aria-busy', 'true');
  });

  it('keeps options usable while loading and announces loading when no options match', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        label="Job"
        multiple
        searchable
        loading
        items={items}
        onValueChange={onValueChange}
      />,
    );
    await screen.getByRole('combobox', { name: 'Job' }).click();
    await screen.getByRole('checkbox', { name: 'Prometheus' }).click();
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus']);
    await screen.getByRole('combobox', { name: 'Job' }).fill('missing');
    await expect.element(screen.getByRole('listbox')).toHaveTextContent('Loading');
  });

  it('renders removable chips without nesting buttons in the basic toggle', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        label="Job"
        multiple
        chips
        items={items}
        defaultValue={['prometheus']}
        onValueChange={onValueChange}
      />,
    );
    const toggle = screen.getByRole('combobox', { name: 'Job', exact: true });
    await screen.getByRole('button', { name: 'Remove Prometheus' }).click();
    expect(onValueChange).toHaveBeenLastCalledWith([]);
    await expect.element(toggle).toHaveFocus();
    await expect.element(screen.getByRole('listbox')).not.toBeInTheDocument();
    expect(toggle.element().querySelector('button')).toBeNull();
    await toggle.click();
    await screen.getByRole('checkbox', { name: 'Kubelet' }).click();
    await expect.element(screen.getByRole('listbox')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect.element(screen.getByRole('listbox')).not.toBeInTheDocument();
  });
});
