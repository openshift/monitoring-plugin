import { describe, expect, it } from 'vitest';

import { parseUsers } from '@/e2e/fixtures/users';

describe('parseUsers', () => {
  it('parses several pairs in order', () => {
    expect(parseUsers('kubeadmin:pw1, testuser-1:pw2')).toEqual([
      { username: 'kubeadmin', password: 'pw1' },
      { username: 'testuser-1', password: 'pw2' },
    ]);
  });

  it('keeps colons in passwords', () => {
    expect(parseUsers('user:a:b')).toEqual([{ username: 'user', password: 'a:b' }]);
  });

  it('returns no users for an empty value', () => {
    expect(parseUsers(undefined)).toEqual([]);
    expect(parseUsers('')).toEqual([]);
  });

  it('rejects entries without a password separator', () => {
    expect(() => parseUsers('kubeadmin')).toThrow('user:password');
  });
});
