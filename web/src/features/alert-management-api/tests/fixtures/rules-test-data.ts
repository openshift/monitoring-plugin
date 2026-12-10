import { processAlertManagementData } from '@/features/alert-management-api/hooks/useAlertManagementData';
import {
  getMockAlertsResponse,
  getMockRulesResponse,
} from '@/features/alert-management-api/tests/fixtures/mock-responses';

// The mock API rules as the rules page receives them: merged with the mock alerts, no silences.
export const testRules = processAlertManagementData(
  getMockRulesResponse(),
  getMockAlertsResponse(),
  {
    data: [],
    isLoading: false,
  },
)!.rules;
