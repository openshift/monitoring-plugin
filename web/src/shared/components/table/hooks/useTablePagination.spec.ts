/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';

import { useTablePagination } from '@/shared/components/table/hooks/useTablePagination';

const mockSetSearchParams = vi.fn();

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();
  return {
    ...actual,
    useSearchParams: () => [new URLSearchParams(), mockSetSearchParams],
  };
});

beforeEach(() => {
  mockSetSearchParams.mockClear();
});

describe('useTablePagination', () => {
  describe('replace navigation', () => {
    it('uses { replace: true } by default when changing the page via onSetPage', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.onSetPage(undefined, 2));

      expect(mockSetSearchParams).toHaveBeenCalledWith(expect.any(Function), { replace: true });
    });

    it('uses { replace: true } by default when changing per-page via onPerPageSelect', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.onPerPageSelect(undefined, 50));

      expect(mockSetSearchParams).toHaveBeenCalledWith(expect.any(Function), { replace: true });
    });

    it('allows callers of setPage to override with { replace: false }', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.setPage(3, { replace: false }));

      expect(mockSetSearchParams).toHaveBeenCalledWith(expect.any(Function), { replace: false });
    });
  });

  describe('URL serialization', () => {
    it('writes the correct page and perPage values to the URL', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.onSetPage(undefined, 3));

      const [updater] = mockSetSearchParams.mock.calls[0];
      const output = updater(new URLSearchParams());

      expect(output.get('page')).toBe('3');
      expect(output.get('perPage')).toBe('20');
    });

    it('resets page to 1 when per-page changes', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.onPerPageSelect(undefined, 50));

      const [updater] = mockSetSearchParams.mock.calls[0];
      const output = updater(new URLSearchParams());

      expect(output.get('page')).toBe('1');
      expect(output.get('perPage')).toBe('50');
    });

    it('returns prev unchanged when page and perPage are already correct', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.onSetPage(undefined, 2));

      const [updater] = mockSetSearchParams.mock.calls[0];
      const prev = new URLSearchParams('page=2&perPage=20');
      const output = updater(prev);

      expect(output).toBe(prev);
    });
  });

  describe('no-op guards', () => {
    it('does not call setSearchParams when the page value has not changed', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.onSetPage(undefined, 1));

      expect(mockSetSearchParams).not.toHaveBeenCalled();
    });

    it('does not call setSearchParams when the per-page value has not changed', () => {
      const { result } = renderHook(() => useTablePagination({ page: 1, perPage: 20 }));

      act(() => result.current.onPerPageSelect(undefined, 20));

      expect(mockSetSearchParams).not.toHaveBeenCalled();
    });
  });
});
