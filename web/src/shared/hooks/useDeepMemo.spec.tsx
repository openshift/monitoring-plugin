/** @vitest-environment jsdom */

import { renderHook } from '@testing-library/react';

import { useDeepMemo } from '@/shared/hooks/useDeepMemo';

const setup = (initialDeps: unknown[]) => {
  const factory = vi.fn((deps: unknown[]) => ({ computedFrom: deps }));
  const hook = renderHook(({ deps }) => useDeepMemo(() => factory(deps), deps), {
    initialProps: { deps: initialDeps },
  });
  return { factory, ...hook };
};

describe('useDeepMemo', () => {
  it('computes the value on the first render', () => {
    const { factory, result } = setup([{ a: 1 }]);

    expect(factory).toHaveBeenCalledOnce();
    expect(result.current).toEqual({ computedFrom: [{ a: 1 }] });
  });

  it('keeps the same value when dependencies are new but deeply equal', () => {
    const { factory, result, rerender } = setup([{ a: 1, nested: { list: [1, 2] } }]);
    const first = result.current;

    rerender({ deps: [{ a: 1, nested: { list: [1, 2] } }] });
    rerender({ deps: [{ a: 1, nested: { list: [1, 2] } }] });

    expect(factory).toHaveBeenCalledOnce();
    expect(result.current).toBe(first);
  });

  it('recomputes when dependencies change deeply, then stays stable', () => {
    const { factory, result, rerender } = setup([{ a: 1, nested: { list: [1, 2] } }]);
    const first = result.current;

    rerender({ deps: [{ a: 1, nested: { list: [1, 2, 3] } }] });

    expect(result.current).not.toBe(first);
    expect(result.current).toEqual({ computedFrom: [{ a: 1, nested: { list: [1, 2, 3] } }] });

    const changed = result.current;
    factory.mockClear();
    rerender({ deps: [{ a: 1, nested: { list: [1, 2, 3] } }] });

    expect(factory).not.toHaveBeenCalled();
    expect(result.current).toBe(changed);
  });

  it('recomputes when object dependencies change back to a previous value', () => {
    const { result, rerender } = setup([{ v: 'x' }]);

    rerender({ deps: [{ v: 'y' }] });
    expect(result.current).toEqual({ computedFrom: [{ v: 'y' }] });

    rerender({ deps: [{ v: 'x' }] });
    expect(result.current).toEqual({ computedFrom: [{ v: 'x' }] });
  });
});
