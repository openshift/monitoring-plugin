import { createInstance } from 'i18next';

import englishCatalog from 'locales/en/plugin__monitoring-plugin.json';

export async function createTestI18n() {
  const namespace = process.env.I18N_NAMESPACE ?? 'plugin__monitoring-plugin';
  const i18n = createInstance();
  await i18n.init({
    lng: 'en',
    defaultNS: namespace,
    keySeparator: false,
    nsSeparator: '~',
    interpolation: { escapeValue: false },
    showSupportNotice: false,
    resources: { en: { [namespace]: englishCatalog } },
  });
  return i18n;
}
