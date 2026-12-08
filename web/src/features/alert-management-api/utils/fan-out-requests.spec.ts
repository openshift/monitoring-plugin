import { fanOutRequests } from '@/features/alert-management-api/utils/fan-out-requests';

const signal = new AbortController().signal;
const forbidden = Object.assign(new Error('forbidden'), { response: { status: 403 } });

describe('fanOutRequests', () => {
  it('returns the admin response without discovering keys', async () => {
    const keys = vi.fn();
    const request = vi.fn();

    await expect(
      fanOutRequests({ admin: async () => ['admin-value'], keys, request, signal }),
    ).resolves.toEqual({ values: ['admin-value'], failedKeys: [], usedFallback: false });
    expect(keys).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('fans out over discovered keys after a permission error and keeps partial results', async () => {
    const result = await fanOutRequests<string, string>({
      admin: async () => {
        throw forbidden;
      },
      keys: async () => ['team-a', 'team-b'],
      request: async (key) => {
        if (key === 'team-b') {
          throw new Error('forbidden');
        }
        return [`${key}-value`];
      },
      signal,
    });

    expect(result).toEqual({
      values: ['team-a-value'],
      failedKeys: ['team-b'],
      usedFallback: true,
    });
  });

  it('rethrows an admin error that is not a permission error', async () => {
    const error = Object.assign(new Error('boom'), { response: { status: 500 } });
    const keys = vi.fn();

    await expect(
      fanOutRequests({
        admin: async () => {
          throw error;
        },
        keys,
        request: async () => [],
        signal,
      }),
    ).rejects.toBe(error);
    expect(keys).not.toHaveBeenCalled();
  });

  it('rethrows the admin error when no keys are discovered', async () => {
    await expect(
      fanOutRequests({
        admin: async () => {
          throw forbidden;
        },
        keys: async () => [],
        request: async () => [],
        signal,
      }),
    ).rejects.toBe(forbidden);
  });

  it('rethrows the admin error when every key request fails', async () => {
    await expect(
      fanOutRequests<string, string>({
        admin: async () => {
          throw forbidden;
        },
        keys: async () => ['team-a'],
        request: async () => {
          throw new Error('forbidden');
        },
        signal,
      }),
    ).rejects.toBe(forbidden);
  });

  it('reports collected failures when failIfAllFail is false', async () => {
    await expect(
      fanOutRequests<string, string>({
        admin: async () => {
          throw forbidden;
        },
        keys: async () => ['team-a'],
        request: async () => {
          throw new Error('forbidden');
        },
        failIfAllFail: false,
        signal,
      }),
    ).resolves.toEqual({ values: [], failedKeys: ['team-a'], usedFallback: true });
  });

  it('never starts the admin request when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const admin = vi.fn();

    await expect(
      fanOutRequests({
        admin,
        keys: async () => [],
        request: async () => [],
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(admin).not.toHaveBeenCalled();
  });

  it('stops before the fan-out when aborted during key discovery', async () => {
    const controller = new AbortController();
    const request = vi.fn();

    await expect(
      fanOutRequests<string, string>({
        admin: async () => {
          throw forbidden;
        },
        keys: async () => {
          controller.abort();
          return ['team-a'];
        },
        request,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('does not start the next batch after an abort', async () => {
    const controller = new AbortController();
    const keys = Array.from({ length: 26 }, (_, index) => `key-${index}`);
    const request = vi.fn(async (key: string) => {
      if (key === 'key-0') {
        controller.abort();
      }
      return [key];
    });

    await expect(
      fanOutRequests<string, string>({
        admin: async () => {
          throw forbidden;
        },
        keys: async () => keys,
        request,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(25);
  });
});
