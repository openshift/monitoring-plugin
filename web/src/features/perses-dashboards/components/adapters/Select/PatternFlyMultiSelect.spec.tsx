/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';

import { PatternFlySelect } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';

vi.mock('@perses-dev/components/next/primitives/defaults', () => ({
  defaultComponents: { Select: vi.fn(() => <div data-testid="default-select" />) },
}));

const items = [{ value: 'prometheus', label: 'Prometheus' }];

describe('PatternFly multi-select', () => {
  it('allows read-only browsing without changing options or select-all', () => {
    const onValueChange = vi.fn();
    render(
      <PatternFlySelect
        label="Job"
        multiple
        searchable
        items={items}
        readOnly
        selectAll
        onValueChange={onValueChange}
      />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Job' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Prometheus' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it.each([0, -1])('collapses all chips when limitChips=%s until input focus', (limitChips) => {
    render(
      <PatternFlySelect
        label="Job"
        multiple
        chips
        searchable
        items={items}
        value={['prometheus']}
        limitChips={limitChips}
      />,
    );
    expect(screen.getByText('+1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove Prometheus' })).toBeNull();
    fireEvent.focus(screen.getByRole('combobox', { name: 'Job' }));
    expect(screen.getByRole('button', { name: 'Remove Prometheus' })).toBeTruthy();
  });

  it.each([true, false])('shows loadingText rather than emptyText while loading=%s', (loading) => {
    render(
      <PatternFlySelect
        label="Job"
        multiple
        items={[]}
        defaultOpen
        loading={loading}
        loadingText="Fetching jobs"
        emptyText="No jobs"
        selectAll
      />,
    );
    expect(screen.getByRole('listbox').textContent).toBe(loading ? 'Fetching jobs' : 'No jobs');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('keeps controlled values unchanged until the caller updates them', () => {
    const onValueChange = vi.fn();
    render(
      <PatternFlySelect
        label="Job"
        items={items}
        multiple
        defaultOpen
        value={[]}
        onValueChange={onValueChange}
      />,
    );
    const checkbox = screen.getByRole('checkbox', { name: 'Prometheus' }) as HTMLInputElement;
    fireEvent.click(checkbox);
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus']);
    expect(checkbox.checked).toBe(false);
  });

  it('honors default input while closed and filter=null when selecting all', () => {
    const onValueChange = vi.fn();
    render(
      <PatternFlySelect
        label="Job"
        multiple
        searchable
        selectAll
        filter={null}
        defaultInputValue="missing"
        items={[...items, { value: 'disabled', label: 'Disabled', disabled: true }]}
        onValueChange={onValueChange}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' }) as HTMLInputElement;
    expect(input.value).toBe('missing');
    fireEvent.click(input);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all matching' }));
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus']);
  });

  it('removes the last chip with Backspace only while the search input is empty', () => {
    const onValueChange = vi.fn();
    render(
      <PatternFlySelect
        label="Job"
        multiple
        chips
        searchable
        items={items}
        defaultValue={['prometheus']}
        onValueChange={onValueChange}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    fireEvent.change(input, { target: { value: 'p' } });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onValueChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onValueChange).toHaveBeenLastCalledWith([]);
  });

  it('toggles uncontrolled options without closing the menu', () => {
    const onValueChange = vi.fn();
    render(
      <PatternFlySelect
        label="Job"
        items={[...items, { value: 0, label: 'Zero' }]}
        multiple
        defaultOpen
        onValueChange={onValueChange}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Prometheus' }));
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Zero' }));
    expect(onValueChange).toHaveBeenLastCalledWith(['prometheus', 0]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Prometheus' }));
    expect(onValueChange).toHaveBeenLastCalledWith([0]);
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('removes a chip without opening the menu and retains cached labels while loading', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <PatternFlySelect
        label="Job"
        multiple
        chips
        searchable
        items={items}
        defaultValue={['prometheus']}
        onValueChange={onValueChange}
      />,
    );
    rerender(
      <PatternFlySelect
        label="Job"
        multiple
        chips
        searchable
        items={[]}
        loading
        onValueChange={onValueChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove Prometheus' }));
    expect(onValueChange).toHaveBeenLastCalledWith([]);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it.each([false, 0])('preserves child-based multi-selects with children=%s', (children) => {
    render(
      <PatternFlySelect aria-label="Job" multiple>
        {children}
      </PatternFlySelect>,
    );
    expect(screen.getByTestId('default-select')).toBeTruthy();
  });

  describe('prop combinations', () => {
    it('keeps label naming and combines className with styles', () => {
      const ariaProps: Record<string, string> = { 'aria-label': 'Other name' };
      const ref = createRef<HTMLElement>();
      render(
        <PatternFlySelect
          {...ariaProps}
          ref={ref}
          label="Job"
          items={items}
          multiple
          chips
          className="custom-multi"
          width={180}
          style={{ margin: 'auto' }}
        />,
      );
      const toggle = screen.getByRole('combobox', { name: 'Job' });
      expect(ref.current).toBe(toggle);
      expect(toggle.closest('.custom-multi')?.getAttribute('style')).toContain('width: 180px');
      expect(toggle.closest('.custom-multi')?.getAttribute('style')).toContain('margin: auto');
    });

    it.each([true, false])('locks chip removal when disabled=%s or read-only', (disabled) => {
      const onClick = vi.fn();
      const onValueChange = vi.fn();
      render(
        <PatternFlySelect
          label="Job"
          items={items}
          multiple
          chips
          searchable
          value={['prometheus']}
          disabled={disabled}
          readOnly={!disabled}
          onClick={onClick}
          onValueChange={onValueChange}
        />,
      );
      expect(screen.queryByRole('button', { name: 'Remove Prometheus' })).toBeNull();
      if (disabled) {
        fireEvent.click(screen.getByRole('button', { name: 'Toggle options' }));
        expect(onClick).not.toHaveBeenCalled();
        expect(screen.queryByRole('listbox')).toBeNull();
      }
      expect(onValueChange).not.toHaveBeenCalled();
    });
  });
});
