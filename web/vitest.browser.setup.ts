import '@patternfly/react-core/dist/styles/base.css';
import { setI18n } from 'react-i18next';
import { afterEach, vi } from 'vitest';
import { cleanup } from 'vitest-browser-react';

import { createTestI18n } from './src/shared/test-utils/create-test-i18n';
import { SERVER_FLAGS } from './src/shared/test-utils/server-flags';

if (typeof window === 'undefined') {
  global.window = { SERVER_FLAGS } as Window & typeof globalThis;
} else {
  window.SERVER_FLAGS = SERVER_FLAGS;
}

setI18n(await createTestI18n());

afterEach(cleanup);

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@openshift-console/dynamic-plugin-sdk/lib/api/common-types')),
  ...(await vi.importActual('./src/shared/test-utils/sdk-const-enums')),
  RedExclamationCircleIcon: (await import('@patternfly/react-icons')).RhUiErrorFillIcon,
  useToast: () => ({ addToast: vi.fn() }),
}));
