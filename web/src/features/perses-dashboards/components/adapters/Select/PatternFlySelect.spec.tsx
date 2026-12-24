/** @vitest-environment jsdom */
import { defaultComponents } from '@perses-dev/components/next/primitives/defaults';
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';

import { PatternFlySelect } from '@/features/perses-dashboards/components/adapters/Select/PatternFlySelect';

vi.mock('@perses-dev/components/next/primitives/defaults', () => ({
  defaultComponents: { Select: vi.fn(() => <div data-testid="default-select" />) },
}));

const items = [{ value: 'prometheus', label: 'Prometheus' }];

describe('PatternFlySelect', () => {
  it('names the searchable input and forwards its ref', () => {
    const ref = createRef<HTMLElement>();
    render(<PatternFlySelect ref={ref} label="Job" searchable items={items} value="prometheus" />);
    const input = screen.getByRole('combobox', { name: 'Job' });
    expect(ref.current).toBe(input);
    expect((input as HTMLInputElement).value).toBe('Prometheus');
  });

  it('forwards the basic toggle ref', () => {
    const ref = createRef<HTMLElement>();
    render(<PatternFlySelect ref={ref} label="Job" items={items} />);
    expect(ref.current).toBe(screen.getByRole('combobox', { name: 'Job' }));
  });

  it('keeps the selected label when refreshed items omit the selection', () => {
    const { rerender } = render(
      <PatternFlySelect label="Job" searchable items={items} value="prometheus" />,
    );
    rerender(<PatternFlySelect label="Job" searchable items={[]} value="prometheus" />);
    expect((screen.getByRole('combobox', { name: 'Job' }) as HTMLInputElement).value).toBe(
      'Prometheus',
    );
  });

  it.each([false, 0])('preserves child-based selects with children=%s', (children) => {
    render(<PatternFlySelect aria-label="Job">{children}</PatternFlySelect>);
    expect(screen.getByTestId('default-select')).toBeTruthy();
  });

  it('keeps PatternFly selection state across loading transitions', () => {
    const { rerender } = render(
      <PatternFlySelect label="Job" items={items} defaultValue="prometheus" searchable />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    rerender(<PatternFlySelect label="Job" items={[]} loading searchable />);
    expect(screen.getByRole('combobox', { name: 'Job' })).toBe(input);
    expect(input.getAttribute('aria-busy')).toBe('true');
    expect((input as HTMLInputElement).value).toBe('Prometheus');
    rerender(<PatternFlySelect label="Job" items={items} searchable />);
    expect((input as HTMLInputElement).value).toBe('Prometheus');
    expect(screen.queryByTestId('default-select')).toBeNull();
  });

  it('preserves virtualization on the default Select', () => {
    render(<PatternFlySelect label="Job" items={items} searchable virtualized />);
    expect(screen.getByTestId('default-select')).toBeTruthy();
    expect(defaultComponents.Select).toHaveBeenCalled();
  });

  it('leaves multi-select on the default Select', () => {
    render(<PatternFlySelect label="Job" items={items} multiple />);
    expect(screen.getByTestId('default-select')).toBeTruthy();
  });

  it.each([true, false])('honors controlled initial open=%s over defaultOpen', (open) => {
    render(
      <PatternFlySelect
        label="Job"
        items={items}
        searchable
        open={open}
        defaultOpen
        defaultValue="prometheus"
        defaultInputValue="missing"
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' }) as HTMLInputElement;
    expect(input.value).toBe(open ? 'missing' : 'Prometheus');
    if (open) expect(screen.getByText('No results')).toBeTruthy();
    else expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('drops the active descendant when the option becomes disabled or disappears', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <PatternFlySelect
        label="Job"
        items={items}
        searchable
        defaultOpen
        onValueChange={onValueChange}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBeTruthy();
    rerender(
      <PatternFlySelect
        label="Job"
        items={[{ ...items[0], disabled: true }]}
        searchable
        defaultOpen
        onValueChange={onValueChange}
      />,
    );
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onValueChange).not.toHaveBeenCalled();
    rerender(
      <PatternFlySelect
        label="Job"
        items={[]}
        searchable
        defaultOpen
        onValueChange={onValueChange}
      />,
    );
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
  });

  it('leaves IME composition keys and caller-prevented keys alone', () => {
    const onValueChange = vi.fn();
    const onKeyDown = vi.fn();
    const { rerender } = render(
      <PatternFlySelect
        label="Job"
        items={items}
        searchable
        defaultOpen
        onValueChange={onValueChange}
        onKeyDown={onKeyDown}
      />,
    );
    const input = screen.getByRole('combobox', { name: 'Job' });
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true });
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onValueChange).not.toHaveBeenCalled();
    expect(onKeyDown).toHaveBeenCalledTimes(3);
    rerender(
      <PatternFlySelect
        label="Job"
        items={items}
        searchable
        defaultOpen
        onValueChange={onValueChange}
        onKeyDown={(event) => event.preventDefault()}
      />,
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onValueChange).not.toHaveBeenCalled();
  });

  describe('prop combinations', () => {
    it('keeps a visible label as the accessible name when an aria-label is also supplied', () => {
      const ariaProps: Record<string, string> = { 'aria-label': 'Other name' };
      render(<PatternFlySelect {...ariaProps} label="Job" searchable items={items} />);
      expect(screen.getByRole('combobox', { name: 'Job' })).toBeTruthy();
    });

    it('combines className, inline styles, and a numeric width', () => {
      render(
        <PatternFlySelect
          label="Job"
          items={items}
          className="custom-select"
          width={120}
          style={{ margin: 'auto' }}
          size="sm"
        />,
      );
      const wrapper = screen.getByRole('combobox', { name: 'Job' }).closest('.custom-select');
      expect(wrapper?.getAttribute('style')).toContain('width: 120px');
      expect(wrapper?.getAttribute('style')).toContain('margin: auto');
    });

    it('does not invoke onClick or open when disabled', () => {
      const onClick = vi.fn();
      const onOpenChange = vi.fn();
      render(
        <PatternFlySelect
          label="Job"
          items={items}
          disabled
          onClick={onClick}
          onOpenChange={onOpenChange}
        />,
      );
      fireEvent.click(screen.getByRole('combobox', { name: 'Job' }));
      expect(onClick).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
    });
  });
});
