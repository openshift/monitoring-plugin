/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';

import { PatternFlyTextField } from '@/features/perses-dashboards/components/adapters/TextField/PatternFlyTextField';

describe('PatternFlyTextField', () => {
  it('shows the value and calls onChange with an event carrying the new text', () => {
    let received = '';
    render(
      <PatternFlyTextField
        label="Name"
        value="a"
        onChange={(event) => {
          received = event.target.value;
        }}
      />,
    );

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'abc' } });

    expect(received).toBe('abc');
  });

  it('names the input from the label', () => {
    render(<PatternFlyTextField label="Cluster" value="" onChange={vi.fn()} />);

    expect(screen.getByRole('textbox', { name: 'Cluster' })).toBeTruthy();
  });

  it('uses aria-label when there is no visible label', () => {
    render(<PatternFlyTextField aria-label="Search" value="" onChange={vi.fn()} />);

    expect(screen.getByRole('textbox', { name: 'Search' })).toBeTruthy();
  });

  it('forwards blur and key events', () => {
    const onBlur = vi.fn();
    const onKeyDown = vi.fn();
    render(
      <PatternFlyTextField
        aria-label="Search"
        value=""
        onChange={vi.fn()}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
      />,
    );
    const input = screen.getByRole('textbox');

    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);

    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it('disables the input', () => {
    render(<PatternFlyTextField aria-label="Search" value="" disabled onChange={vi.fn()} />);

    expect((screen.getByRole('textbox') as HTMLInputElement).disabled).toBe(true);
  });

  it('makes the input read-only', () => {
    render(<PatternFlyTextField aria-label="Search" value="x" readOnly onChange={vi.fn()} />);

    expect((screen.getByRole('textbox') as HTMLInputElement).readOnly).toBe(true);
  });

  it('applies a numeric or string width and ignores responsive objects', () => {
    const { rerender } = render(
      <PatternFlyTextField aria-label="Search" value="" width="120px" onChange={vi.fn()} />,
    );
    expect(screen.getByRole('textbox').closest('div')?.getAttribute('style')).toContain('120px');

    rerender(
      <PatternFlyTextField
        aria-label="Search"
        value=""
        width={{ sm: '10px' }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('textbox').closest('div')?.getAttribute('style') ?? '').not.toContain(
      '10px',
    );
  });

  it('marks the input invalid when status is error', () => {
    render(<PatternFlyTextField aria-label="Search" value="" status="error" onChange={vi.fn()} />);

    expect(screen.getByRole('textbox').getAttribute('aria-invalid')).toBe('true');
  });
});
