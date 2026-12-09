/** @vitest-environment jsdom */

import { act, renderHook } from '@testing-library/react';

import { useLocalStorage } from '@/features/logging/hooks/useLocalStorage';

afterEach(() => {
  window.localStorage.clear();
});

it('reads and updates a stored value reactively', () => {
  window.localStorage.setItem('test-key', JSON.stringify({ value: 'initial' }));

  const { result } = renderHook(() => useLocalStorage<{ value: string }>('test-key'));

  expect(result.current[0]).toEqual({ value: 'initial' });

  act(() => {
    result.current[1]({ value: 'updated' });
  });

  expect(result.current[0]).toEqual({ value: 'updated' });
  expect(JSON.parse(window.localStorage.getItem('test-key') ?? 'null')).toEqual({
    value: 'updated',
  });
});

it('handles malformed values and cross-tab storage events', () => {
  window.localStorage.setItem('test-key', '{invalid');

  const { result } = renderHook(() => useLocalStorage<{ value: string }>('test-key'));

  expect(result.current[0]).toBeNull();

  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'test-key',
        newValue: JSON.stringify({ value: 'from-other-tab' }),
      }),
    );
  });

  expect(result.current[0]).toEqual({ value: 'from-other-tab' });
});
