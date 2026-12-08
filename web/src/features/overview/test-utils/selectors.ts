import { page } from 'vitest/browser';

import { DataTestIDs } from '@/shared/constants/data-test';

export const summaryStat = (id: string) =>
  page.getByTestId(`${DataTestIDs.OverviewPage.SummaryStat}-${id}`);

export const capabilityCard = (id: string) =>
  page.getByTestId(`${DataTestIDs.OverviewPage.CapabilityCard}-${id}`);
