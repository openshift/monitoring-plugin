import type { TFunction } from 'i18next';

export const queryErrorMessage = (error: unknown, t: TFunction): string => {
  if (error instanceof Error || error instanceof DOMException) {
    return error.name === 'TimeoutError' ? t('Query timed out') : error.message || error.name;
  }
  return typeof error === 'string' ? error : t('Unknown error');
};
