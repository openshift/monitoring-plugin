import type { HttpError } from '@openshift-console/dynamic-plugin-sdk';

/** Bounds parallel per-key requests so a fallback does not storm the API server. */
const MAX_CONCURRENT_REQUESTS = 25;

const isPermissionError = (error: unknown): boolean => {
  const status = (error as HttpError)?.response?.status;
  return status === 401 || status === 403;
};

type FanOutResult<TValue, TKey> = {
  values: TValue[];
  failedKeys: TKey[];
  /** True when the admin request was denied and the values came from the fan-out. */
  usedFallback: boolean;
};

type FanOutOptions<TValue, TKey> = {
  /** Cluster-wide request, attempted first. */
  admin: (signal: AbortSignal) => Promise<TValue[]>;
  /** Keys to request when the admin request is denied; called only on fallback. */
  keys: (signal: AbortSignal) => Promise<TKey[]>;
  /** One request per key. Failures are collected, not thrown. */
  request: (key: TKey, signal: AbortSignal) => Promise<TValue[]>;
  /** Admin errors that warrant the fallback. Defaults to 401/403. */
  shouldFallBack?: (error: unknown) => boolean;
  /** Throw the admin error when every key request fails. Defaults to true. */
  failIfAllFail?: boolean;
  signal: AbortSignal;
};

/**
 * Requests everything in one admin call and falls back to bounded per-key
 * requests when the admin call is denied. An abort wins over both outcomes.
 */
export const fanOutRequests = async <TValue, TKey>({
  admin,
  keys,
  request,
  shouldFallBack = isPermissionError,
  failIfAllFail = true,
  signal,
}: FanOutOptions<TValue, TKey>): Promise<FanOutResult<TValue, TKey>> => {
  signal.throwIfAborted();

  let adminValues: TValue[] | null = null;
  let adminError: unknown = undefined;
  try {
    adminValues = await admin(signal);
  } catch (error) {
    adminError = error;
  }
  signal.throwIfAborted();

  if (adminValues !== null) {
    return { values: adminValues, failedKeys: [], usedFallback: false };
  }
  if (!shouldFallBack(adminError)) {
    throw adminError;
  }

  const requestedKeys = await keys(signal);
  signal.throwIfAborted();
  if (requestedKeys.length === 0) {
    throw adminError;
  }

  const values: TValue[] = [];
  const failedKeys: TKey[] = [];

  for (let offset = 0; offset < requestedKeys.length; offset += MAX_CONCURRENT_REQUESTS) {
    const batch = requestedKeys.slice(offset, offset + MAX_CONCURRENT_REQUESTS);
    const responses = await Promise.allSettled(batch.map((key) => request(key, signal)));
    signal.throwIfAborted();

    responses.forEach((response, index) => {
      if (response.status === 'fulfilled') {
        values.push(...response.value);
      } else {
        failedKeys.push(batch[index]);
      }
    });
  }

  if (failIfAllFail && failedKeys.length === requestedKeys.length) {
    throw adminError;
  }

  return { values, failedKeys, usedFallback: true };
};
