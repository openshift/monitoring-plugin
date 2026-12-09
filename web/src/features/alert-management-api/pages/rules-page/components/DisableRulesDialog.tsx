import { useToast } from '@openshift-console/dynamic-plugin-sdk';
import { AlertVariant, Button, Content } from '@patternfly/react-core';
import { useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type { ComponentProps } from 'react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BulkActionDialog } from '@/features/alert-management-api/components/bulk-actions/BulkActionDialog';
import { ImpactedItemsSection } from '@/features/alert-management-api/components/bulk-actions/ImpactedItemsSection';
import { DisableRuleReviewItem } from '@/features/alert-management-api/pages/rules-page/components/DisableRuleReviewItem';
import type { AggregateDisableResult } from '@/features/alert-management-api/pages/rules-page/utils/disable-outcome';
import { aggregateDisableResult } from '@/features/alert-management-api/pages/rules-page/utils/disable-outcome';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import {
  getGetAlertsQueryKey,
  getGetRulesQueryKey,
  useBulkUpdateAlertRules,
} from '@/shared/clients/alert-management-api/generated/api';

type DisableRulesDialogProps = {
  rules: readonly ManagedRule[];
  isSelectionCurrent: boolean;
  onRulesDisabled: (ids: ReadonlySet<string>) => void;
  onRefreshRequired: () => void;
  onClose: () => void;
};

function getFeedback(
  t: TFunction,
  rules: readonly ManagedRule[],
  outcome: AggregateDisableResult | undefined,
  requestError: string | undefined,
): ComponentProps<typeof BulkActionDialog>['alert'] {
  if (requestError !== undefined) {
    return {
      variant: 'danger',
      title: t('Could not confirm alert rule changes'),
      description: requestError,
    };
  }

  if (!outcome) {
    return undefined;
  }

  const succeeded = outcome.succeeded.size;
  const namesById = new Map(rules.map(({ id, name }) => [id, name]));
  return {
    variant: succeeded > 0 ? 'warning' : 'danger',
    title:
      succeeded > 0
        ? t('Some alert rules were not confirmed disabled')
        : t('No alert rules were confirmed disabled'),
    description: (
      <>
        <p>
          {t('{{succeeded}} disabled, {{failed}} failed, {{unconfirmed}} unconfirmed', {
            succeeded,
            failed: outcome.failed.length,
            unconfirmed: outcome.unconfirmed.length,
          })}
        </p>
        <ul>
          {outcome.failed.map(({ id, message }) => (
            <li key={id}>
              {t('{{rule}}: {{message}}', {
                rule: namesById.get(id) ?? id,
                message: message || t('The API did not provide an error message.'),
              })}
            </li>
          ))}
          {outcome.unconfirmed.map((id) => (
            <li key={id}>
              {t('{{rule}}: No result was returned.', { rule: namesById.get(id) ?? id })}
            </li>
          ))}
        </ul>
      </>
    ),
  };
}

export function DisableRulesDialog({
  rules,
  isSelectionCurrent,
  onRulesDisabled,
  onRefreshRequired,
  onClose,
}: DisableRulesDialogProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  const hasSubmitted = useRef(false);
  const [outcome, setOutcome] = useState<AggregateDisableResult>();

  const refreshAfterDisable = async (uncertain: boolean) => {
    const refreshed = await Promise.allSettled(
      [getGetRulesQueryKey(), getGetAlertsQueryKey()].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }, { throwOnError: true }),
      ),
    );
    if (uncertain && refreshed.some(({ status }) => status === 'rejected')) {
      onRefreshRequired();
    }
  };

  const disableRules = useBulkUpdateAlertRules({
    mutation: {
      onSuccess: async (response, { data: { ruleIds } }) => {
        const result = aggregateDisableResult(ruleIds, response?.rules ?? []);
        if (result.succeeded.size > 0) {
          onRulesDisabled(result.succeeded);
        }
        if (result.succeeded.size === ruleIds.length) {
          onClose();
          addToast({
            variant: AlertVariant.success,
            title: t('Disabled {{count}} alert rule.', {
              count: result.succeeded.size,
              defaultValue_one: 'Disabled {{count}} alert rule.',
              defaultValue_other: 'Disabled {{count}} alert rules.',
            }),
            content: null,
            dismissible: true,
            timeout: 8000,
          });
        } else {
          setOutcome(result);
        }
        const uncertain = result.unconfirmed.length > 0;
        if (result.succeeded.size > 0 || uncertain) {
          await refreshAfterDisable(uncertain);
        }
      },
      onError: () => refreshAfterDisable(true),
    },
  });

  const { isPending, isSuccess, isError, error } = disableRules;
  const isFinished = isSuccess || isError;
  const requestError = isError
    ? error?.json?.error || error?.message || t('No error details were returned.')
    : undefined;
  const count = rules.length;
  let feedback = getFeedback(t, rules, isSuccess ? outcome : undefined, requestError);
  if (!isSelectionCurrent && !isPending && !isFinished) {
    feedback = {
      variant: 'warning',
      title: t('The selection changed. Close this dialog and review the current selection.'),
    };
  }

  const handleConfirm = () => {
    if (!isSelectionCurrent || hasSubmitted.current) {
      return;
    }
    hasSubmitted.current = true;
    disableRules.mutate({
      data: { ruleIds: rules.map(({ id }) => id), alertingRuleEnabled: false },
    });
  };

  const handleClose: ComponentProps<typeof BulkActionDialog>['onClose'] = (event) => {
    if (!hasSubmitted.current || isFinished) {
      onClose();
    } else if (event.type === 'keydown') {
      event.stopPropagation();
    }
  };

  return (
    <BulkActionDialog
      isOpen
      title={t('Disable alert rules?')}
      description={t('Stop the rule from running altogether.')}
      body={
        !isFinished && (
          <Content>
            <Content component="p">
              <strong>
                {t('Are you sure you want to disable {{count}} selected alert rule?', {
                  count,
                  defaultValue_one:
                    'Are you sure you want to disable {{count}} selected alert rule?',
                  defaultValue_other:
                    'Are you sure you want to disable {{count}} selected alert rules?',
                })}
              </strong>
            </Content>
            <Content component="p">
              {t(
                "Disabling an alert rule means you will no longer receive notifications when the conditions it monitors are met. This could lead to undetected issues that might impact your system's performance or availability.",
              )}
            </Content>
          </Content>
        )
      }
      items={
        !isFinished && (
          <ImpactedItemsSection
            title={t('Alert rules to disable')}
            items={rules}
            renderItem={(rule) => <DisableRuleReviewItem key={rule.id} rule={rule} />}
          />
        )
      }
      alert={feedback}
      actions={
        <>
          {!isFinished && (
            <Button
              variant="primary"
              isDisabled={!isSelectionCurrent || isPending}
              isLoading={isPending}
              onClick={handleConfirm}
            >
              {t('Disable {{count}} alert rule', {
                count,
                defaultValue_one: 'Disable {{count}} alert rule',
                defaultValue_other: 'Disable {{count}} alert rules',
              })}
            </Button>
          )}
          <Button
            variant={isFinished ? 'primary' : 'link'}
            isDisabled={isPending}
            onClick={handleClose}
          >
            {isFinished ? t('Close') : t('Cancel')}
          </Button>
        </>
      }
      onClose={handleClose}
    />
  );
}
