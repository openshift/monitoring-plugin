import { describe, expect, it } from 'vitest';

import { selectSuites } from '@/e2e/suites';

describe('selectSuites', () => {
  it('keeps each requested suite once, in requested order', () => {
    expect(selectSuites(' monitoring\tother monitoring ', ['other', 'monitoring'])).toEqual([
      'monitoring',
      'other',
    ]);
  });
});
