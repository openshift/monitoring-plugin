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
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Job' }));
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

  it('preserves multi-select and loading modes', () => {
    const { rerender } = render(
      <PatternFlySelect label="Job" items={items} multiple value={['prometheus']} />,
    );
    expect(screen.getByTestId('default-select')).toBeTruthy();
    rerender(<PatternFlySelect label="Job" items={items} loading />);
    expect(screen.getByTestId('default-select')).toBeTruthy();
    expect(defaultComponents.Select).toHaveBeenCalled();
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
      const wrapper = screen.getByRole('button', { name: 'Job' }).closest('.custom-select');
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
      fireEvent.click(screen.getByRole('button', { name: 'Job' }));
      expect(onClick).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
    });
  });
});
