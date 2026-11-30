import type { Translate } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/translate';

const serverMessage = (body: unknown): string | null => {
  const error = (body as { error?: unknown } | null | undefined)?.error;
  return typeof error === 'string' && error.trim() !== '' ? error : null;
};

const statusOf = (error: unknown): number => {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' ? status : 0;
};

export const mapCreateFailure = (error: unknown, t: Translate): string =>
  mapCreateError(statusOf(error), (error as { json?: unknown } | null)?.json, t);

// Server messages are shown as sent: the backend does not localize them.
export const mapCreateError = (status: number, body: unknown, t: Translate): string => {
  switch (status) {
    case 400:
      return serverMessage(body) ?? t('The alert rule is not valid.');
    case 403:
      return t('You do not have permission to create alert rules.');
    case 409:
      return serverMessage(body) ?? t('An alert rule with the same definition already exists.');
    case 405:
      return serverMessage(body) ?? t('The rule cannot be added to the selected target.');
    default:
      return t('The alert rule could not be created.');
  }
};
