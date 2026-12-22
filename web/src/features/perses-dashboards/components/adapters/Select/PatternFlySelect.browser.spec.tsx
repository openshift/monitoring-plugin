import { useState } from 'react';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { PatternFlySelect } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';

const items = [
  { value: 'prometheus', label: 'Prometheus' },
  { value: 'kubelet', label: 'Kubelet' },
  { value: 'disabled', label: 'Disabled', disabled: true },
];

describe('PatternFlySelect', () => {
  it('preserves the selected-label width when opening and closing a variable select', async () => {
    const label = 'shared-services-cluster';
    function VariableSelect() {
      const [typedText, setTypedText] = useState<string>();
      return (
        <PatternFlySelect
          label="Cluster"
          searchable
          size="sm"
          items={[{ value: label, label }]}
          value={label}
          onInputValueChange={setTypedText}
          width={typedText === undefined || typedText === label ? 232 : 120}
        />
      );
    }
    const screen = await render(<VariableSelect />);
    const input = screen.getByRole('combobox', { name: 'Cluster' });
    const control = input.element().closest('.pf-v6-c-menu-toggle');
    if (!control) throw new Error('Expected a PatternFly menu toggle');
    const initialWidth = control.getBoundingClientRect().width;

    await input.click();
    expect(control.getBoundingClientRect().width).toBe(initialWidth);
    await userEvent.keyboard('{Escape}');
    expect(control.getBoundingClientRect().width).toBe(initialWidth);
    await screen.getByRole('button', { name: 'Toggle options' }).click();
    expect(control.getBoundingClientRect().width).toBe(initialWidth);
    await screen.getByRole('button', { name: 'Toggle options' }).click();
    expect(control.getBoundingClientRect().width).toBe(initialWidth);
    await expect.element(input).toHaveValue(label);
  });

  it.each([100, 180])('keeps the input and padded arrow inside a %spx control', async (width) => {
    const screen = await render(
      <PatternFlySelect
        label="Cluster"
        searchable
        size={width === 100 ? 'sm' : 'md'}
        width={width}
        items={[{ value: 'prod-cluster-01', label: 'prod-cluster-01' }]}
        value="prod-cluster-01"
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Cluster' }).element();
    const arrow = screen.getByRole('button', { name: 'Toggle options' }).element();
    const control = input.closest('.pf-v6-c-menu-toggle');
    expect(control).not.toBeNull();
    if (!control) throw new Error('Expected the input inside a PatternFly menu toggle');
    const bounds = control.getBoundingClientRect();
    expect(Math.round(bounds.width)).toBe(width);
    expect(Math.round(input.getBoundingClientRect().right)).toBeLessThanOrEqual(
      Math.round(arrow.getBoundingClientRect().left),
    );
    expect(Math.round(arrow.getBoundingClientRect().right)).toBeLessThanOrEqual(
      Math.round(bounds.right),
    );
    expect(parseFloat(getComputedStyle(arrow).paddingInlineEnd)).toBeGreaterThan(0);
    await userEvent.tab();
    await expect.element(input).toHaveFocus();
  });

  it('selects a single option and closes the list', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        label="Job"
        items={items}
        value="prometheus"
        onValueChange={onValueChange}
      />,
    );
    await screen.getByRole('combobox', { name: 'Job', exact: true }).click();
    await screen.getByRole('option', { name: 'Kubelet' }).click();
    expect(onValueChange).toHaveBeenCalledWith('kubelet');
    await expect.element(screen.getByRole('listbox')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('combobox', { name: 'Job', exact: true })).toHaveFocus();
  });

  it('reports the newly selected label when resetting uncontrolled search', async () => {
    const onInputValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        label="Job"
        searchable
        items={items}
        value="prometheus"
        onInputValueChange={onInputValueChange}
      />,
    );
    await screen.getByRole('combobox', { name: 'Job' }).fill('kube');
    await screen.getByRole('option', { name: 'Kubelet' }).click();
    expect(onInputValueChange).toHaveBeenLastCalledWith('Kubelet');
    await expect.element(screen.getByRole('combobox', { name: 'Job' })).toHaveFocus();
  });

  it('filters typeahead options and clears search when closed', async () => {
    const onInputValueChange = vi.fn();
    const onOpenChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        label="Job"
        searchable
        items={items}
        value="prometheus"
        onInputValueChange={onInputValueChange}
        onOpenChange={onOpenChange}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    await input.fill('kube');
    await expect.element(screen.getByRole('option', { name: 'Kubelet' })).toBeVisible();
    await expect
      .element(screen.getByRole('option', { name: 'Prometheus' }))
      .not.toBeInTheDocument();
    await input.fill('not-a-job');
    await expect.element(screen.getByText('No results')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(onInputValueChange).toHaveBeenLastCalledWith('Prometheus');
    await expect.element(input).toHaveValue('Prometheus');
  });

  it('supports controlled search and keyboard selection without choosing disabled options', async () => {
    const onValueChange = vi.fn();
    function Controlled() {
      const [inputValue, setInputValue] = useState('');
      return (
        <PatternFlySelect
          label="Job"
          searchable
          items={items}
          value="prometheus"
          inputValue={inputValue}
          onInputValueChange={setInputValue}
          onValueChange={onValueChange}
        />
      );
    }
    const screen = await render(<Controlled />);
    const input = screen.getByRole('combobox', { name: 'Job' });
    await input.fill('kube');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onValueChange).toHaveBeenCalledWith('kubelet');
    await expect.element(input).toHaveValue('');
  });

  it('keeps number values as numbers', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect
        aria-label="Count"
        items={[{ value: 0, label: 'Zero' }]}
        onValueChange={onValueChange}
      />,
    );
    await screen.getByRole('combobox', { name: 'Count', exact: true }).click();
    await screen.getByRole('option', { name: 'Zero' }).click();
    expect(onValueChange).toHaveBeenCalledWith(0);
  });

  it('skips disabled options with arrow keys and safely handles an empty search', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <PatternFlySelect label="Job" searchable items={items} onValueChange={onValueChange} />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    await input.click();
    await userEvent.keyboard('{ArrowUp}{Enter}');
    expect(onValueChange).toHaveBeenCalledWith('kubelet');
    onValueChange.mockClear();
    await input.fill('no-match');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('does not filter locally when filter is null', async () => {
    const screen = await render(
      <PatternFlySelect label="Job" searchable items={items} filter={null} />,
    );
    await screen.getByRole('combobox', { name: 'Job' }).fill('no-match');
    await expect.element(screen.getByRole('option', { name: 'Prometheus' })).toBeVisible();
    await expect.element(screen.getByRole('option', { name: 'Kubelet' })).toBeVisible();
  });

  it('does not open a disabled field or change a read-only value', async () => {
    const onValueChange = vi.fn();
    const screen = await render(
      <>
        <PatternFlySelect label="Disabled job" disabled items={items} />
        <PatternFlySelect
          label="Locked job"
          readOnly
          searchable
          items={items}
          value="prometheus"
          onValueChange={onValueChange}
        />
      </>,
    );
    await expect
      .element(screen.getByRole('combobox', { name: 'Disabled job', exact: true }))
      .toBeDisabled();
    await screen.getByRole('combobox', { name: 'Locked job' }).click();
    await screen.getByRole('option', { name: 'Kubelet' }).click();
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
