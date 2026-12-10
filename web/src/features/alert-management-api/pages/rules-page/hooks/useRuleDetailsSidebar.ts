import { useToast } from '@openshift-console/dynamic-plugin-sdk';
import { AlertVariant } from '@patternfly/react-core';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { QueryParams } from '@/shared/constants/query-params';

const removeRuleSelection = (params: URLSearchParams) => {
  const next = new URLSearchParams(params);
  next.delete(QueryParams.AlertRuleID);
  next.delete(QueryParams.AlertID);
  next.delete(QueryParams.Tab);
  return next;
};

export function useRuleDetailsSidebar(rules: ManagedRule[] | undefined) {
  const [params, setParams] = useSearchParams();
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { addToast } = useToast();
  const ruleID = params.get(QueryParams.AlertRuleID);
  const hasSelection = params.has(QueryParams.AlertRuleID);
  const selectedRule = useMemo(
    () => (ruleID ? rules?.find((rule) => rule.id === ruleID) : undefined),
    [ruleID, rules],
  );
  // Rules have already been fetched but there isn't a match for the selected ID.
  const missingRuleInList = !!rules && !selectedRule;
  const isInvalid = hasSelection && (!ruleID || missingRuleInList);

  useEffect(() => {
    if (isInvalid) {
      addToast({
        title: t('Alert rule not found'),
        variant: AlertVariant.warning,
        content: t('No alert rule found with the specified ID'),
        dismissible: true,
      });
      setParams(removeRuleSelection(params), { replace: true });
    }
  }, [isInvalid, setParams, addToast, t, params]);

  const closeRuleDetails = () => setParams(removeRuleSelection(params));

  return { selectedRule, closeRuleDetails };
}
