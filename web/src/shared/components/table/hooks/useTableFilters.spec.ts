/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';

import { useTableFilters } from '@/shared/components/table/hooks/useTableFilters';

let mockSearchParams = new URLSearchParams();
const mockSetSearchParams = vi.fn();

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();
  return {
    ...actual,
    useSearchParams: () => [mockSearchParams, mockSetSearchParams],
  };
});

beforeEach(() => {
  mockSearchParams = new URLSearchParams();
  mockSetSearchParams.mockClear();
});

describe('useTableFilters', () => {
  describe('replace navigation', () => {
    it('syncs initial filters to the URL on mount when they are absent from the URL', () => {
      renderHook(() => useTableFilters({ initialFilters: { severity: 'critical' } }));

      expect(mockSetSearchParams).toHaveBeenCalledWith(expect.any(Function), { replace: true });
    });

    it('does not call setSearchParams on mount when params are already in sync', () => {
      mockSearchParams = new URLSearchParams('severity=critical');

      renderHook(() => useTableFilters({ initialFilters: { severity: 'critical' } }));

      expect(mockSetSearchParams).not.toHaveBeenCalled();
    });

    it('calls setSearchParams with { replace: true } when a filter changes', () => {
      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { severity: '', name: '' } }),
      );

      mockSetSearchParams.mockClear();
      act(() => result.current.onSetFilters({ severity: 'critical' }));

      expect(mockSetSearchParams).toHaveBeenCalledWith(expect.any(Function), { replace: true });
    });

    it('calls setSearchParams with { replace: true } when filters are cleared', () => {
      mockSearchParams = new URLSearchParams('severity=critical');
      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { severity: 'critical' } }),
      );

      mockSetSearchParams.mockClear();
      act(() => result.current.clearAllFilters());

      expect(mockSetSearchParams).toHaveBeenCalledWith(expect.any(Function), { replace: true });
    });

    it('never calls setSearchParams without the replace option', () => {
      const { result } = renderHook(() => useTableFilters({ initialFilters: { severity: '' } }));

      act(() => result.current.onSetFilters({ severity: 'warning' }));
      act(() => result.current.deleteFilter('severity'));

      for (const call of mockSetSearchParams.mock.calls) {
        expect(call[1]).toEqual({ replace: true });
      }
    });
  });

  describe('URL hydration', () => {
    it('initializes filters from URL search params on mount', () => {
      mockSearchParams = new URLSearchParams('severity=critical&name=test');

      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { severity: '', name: '' } }),
      );

      expect(result.current.filters).toEqual({ severity: 'critical', name: 'test' });
    });

    it('falls back to initialFilters for keys absent from the URL', () => {
      mockSearchParams = new URLSearchParams('severity=warning');

      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { severity: '', name: 'default' } }),
      );

      expect(result.current.filters).toEqual({ severity: 'warning', name: 'default' });
    });

    it('collects repeated URL keys into an array for array filters', () => {
      mockSearchParams = new URLSearchParams('tag=foo&tag=bar');

      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { tag: [] as string[] } }),
      );

      expect(result.current.filters).toEqual({ tag: ['foo', 'bar'] });
    });

    it('falls back to initialFilters when an array filter key has no URL values', () => {
      mockSearchParams = new URLSearchParams(); // 'tag' key absent → getAll returns []

      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { tag: ['default'] as string[] } }),
      );

      expect(result.current.filters).toEqual({ tag: ['default'] });
    });
  });

  describe('URL serialization', () => {
    it('writes only non-empty filter values to the URL', () => {
      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { severity: '', name: '' } }),
      );

      mockSetSearchParams.mockClear();
      act(() => result.current.onSetFilters({ severity: 'critical' }));

      const [updater] = mockSetSearchParams.mock.calls[0];
      const output = updater(new URLSearchParams());

      expect(output.get('severity')).toBe('critical');
      expect(output.has('name')).toBe(false);
    });

    it('removes filter params from the URL when filters are cleared', () => {
      mockSearchParams = new URLSearchParams('severity=critical');
      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { severity: 'critical' } }),
      );

      mockSetSearchParams.mockClear();
      act(() => result.current.clearAllFilters());

      const [updater] = mockSetSearchParams.mock.calls[0];
      const output = updater(new URLSearchParams('severity=critical'));

      expect(output.has('severity')).toBe(false);
    });

    it('resets array filters to empty arrays and removes their URL params when cleared', () => {
      mockSearchParams = new URLSearchParams('tags=foo&tags=bar');
      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { tags: ['foo', 'bar'] as string[] } }),
      );

      mockSetSearchParams.mockClear();
      act(() => result.current.clearAllFilters());

      expect(result.current.filters).toEqual({ tags: [] });

      const [updater] = mockSetSearchParams.mock.calls[0];
      const output = updater(new URLSearchParams('tags=foo&tags=bar'));

      expect(output.has('tags')).toBe(false);
    });

    it('clears only the specified filters and leaves others intact via onDeleteFilters', () => {
      const { result } = renderHook(() =>
        useTableFilters({ initialFilters: { severity: 'critical', name: 'test' } }),
      );

      mockSetSearchParams.mockClear();
      act(() => result.current.onDeleteFilters({ severity: 'critical' }));

      const [updater] = mockSetSearchParams.mock.calls[0];
      const output = updater(new URLSearchParams('severity=critical&name=test'));

      expect(output.has('severity')).toBe(false);
      expect(output.get('name')).toBe('test');
    });

    it('does not call setSearchParams when URL content would not change', () => {
      mockSearchParams = new URLSearchParams('severity=critical');

      renderHook(() => useTableFilters({ initialFilters: { severity: 'critical' } }));

      expect(mockSetSearchParams).not.toHaveBeenCalled();
    });
  });
});
