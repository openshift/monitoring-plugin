import { DocumentTitle, useToast } from '@openshift-console/dynamic-plugin-sdk';
import type { WizardFooterProps } from '@patternfly/react-core';
import {
  Alert,
  AlertVariant,
  Content,
  PageSection,
  PageSectionTypes,
  Stack,
  Title,
  useWizardContext,
  Wizard,
  WizardStep,
} from '@patternfly/react-core';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import '@/features/alert-management-api/pages/create-alert-rule-page/create-alert-rule-page.css';
import { DetailsStep } from '@/features/alert-management-api/pages/create-alert-rule-page/components/DetailsStep';
import { MetadataStep } from '@/features/alert-management-api/pages/create-alert-rule-page/components/MetadataStep';
import { ReviewStep } from '@/features/alert-management-api/pages/create-alert-rule-page/components/ReviewStep';
import { useRuleDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import {
  PLATFORM_ALERTING_RULE,
  STEP_TITLES,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  RuleDraft,
  StepId,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { mapCreateFailure } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/errors';
import { toCreateAlertRuleRequest } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/payload';
import {
  isDraftValid,
  isStepValid,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { ALERT_RULES_PATH } from '@/features/alert-management-api/utils/urls';
import {
  getGetRulesQueryKey,
  useCreateAlertRule,
} from '@/shared/clients/alert-management-api/generated/api';
import { DataTestIDs } from '@/shared/constants/data-test';

const SECTION_TITLES: Record<StepId, string> = {
  details: 'Alert rule definition',
  metadata: 'Metadata and notifications',
  review: 'Review and create',
};

// Wizard renders step ids as DOM ids on its nav buttons, so keep them namespaced.
const wizardStepId = (step: StepId) => `create-alert-rule-${step}`;

const StepBody = ({ step, children }: { step: StepId; children: ReactNode }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Stack hasGutter>
      <Title headingLevel="h2" data-test={DataTestIDs.CreateAlertRuleWizard.StepTitle}>
        {t(SECTION_TITLES[step])}
      </Title>
      {children}
    </Stack>
  );
};

// Edit links need the wizard context, which only exists inside <Wizard>.
const ReviewWithEditLinks = ({ draft }: { draft: RuleDraft }) => {
  const { goToStepById } = useWizardContext();
  return <ReviewStep draft={draft} onEdit={(step) => goToStepById(wizardStepId(step))} />;
};

export const CreateAlertRulePage = () => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { draft, update } = useRuleDraft();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const createRule = useCreateAlertRule();
  const queryClient = useQueryClient();
  // A failed create is tied to the draft it was submitted with, so the next
  // edit hides the error without an effect.
  const [submitError, setSubmitError] = useState<{ message: string; draft: RuleDraft } | null>(
    null,
  );
  const visibleSubmitError = submitError?.draft === draft ? submitError.message : null;

  const submit = async () => {
    setSubmitError(null);
    const request = toCreateAlertRuleRequest(draft);
    try {
      await createRule.mutateAsync({ data: request });
      // The rules table caches its rows; drop them so the new rule shows up.
      await queryClient.invalidateQueries({ queryKey: getGetRulesQueryKey() });
      addToast({
        title: t('Alert rule created'),
        variant: AlertVariant.success,
        content: t('{{name}} was added to {{source}}.', {
          name: request.alertingRule.alert,
          source: request.prometheusRule?.prometheusRuleName ?? PLATFORM_ALERTING_RULE.name,
        }),
        // Console keeps toasts on screen unless told otherwise.
        timeout: 8000,
        dismissible: true,
      });
      navigate(ALERT_RULES_PATH);
    } catch (error) {
      setSubmitError({ message: mapCreateFailure(error, t), draft });
    }
  };

  const stepProps = (step: StepId) => ({
    id: wizardStepId(step),
    name: t(STEP_TITLES[step]),
    navItem: { ouiaId: `${DataTestIDs.CreateAlertRuleWizard.StepNavItem}-${step}` },
    isDisabled: createRule.isPending && step !== 'review',
  });

  const footer = (step: StepId): Partial<WizardFooterProps> => ({
    className: 'alert-management-api__create-alert-rule-footer',
    isNextDisabled: !isStepValid(draft, step),
    nextButtonProps: { ouiaId: DataTestIDs.CreateAlertRuleWizard.NextButton },
    backButtonProps: { ouiaId: DataTestIDs.CreateAlertRuleWizard.BackButton },
  });

  return (
    <>
      <DocumentTitle>{t('Create alert rule')}</DocumentTitle>
      <PageSection>
        <Content>
          <Title headingLevel="h1">{t('Create alert rule')}</Title>
          <Content component="p">
            {t(
              'Ensure the stability and performance of your OpenShift clusters by creating custom alert rules that notify you when critical conditions are detected in your observability data.',
            )}
          </Content>
        </Content>
      </PageSection>
      <PageSection type={PageSectionTypes.wizard} aria-label={t('Create alert rule')}>
        <Wizard
          isVisitRequired
          navAriaLabel={t('Create alert rule steps')}
          onClose={() => {
            if (!createRule.isPending) {
              navigate(ALERT_RULES_PATH);
            }
          }}
        >
          <WizardStep {...stepProps('details')} footer={footer('details')}>
            <StepBody step="details">
              <DetailsStep draft={draft} onChange={update} />
            </StepBody>
          </WizardStep>
          <WizardStep {...stepProps('metadata')} footer={footer('metadata')}>
            <StepBody step="metadata">
              <MetadataStep draft={draft} onChange={update} />
            </StepBody>
          </WizardStep>
          <WizardStep
            {...stepProps('review')}
            footer={{
              ...footer('review'),
              nextButtonText: t('Create alert rule'),
              onNext: submit,
              // Earlier steps stay editable from the nav after review is
              // reached, so passing each step once is not enough to submit.
              isNextDisabled: !isDraftValid(draft) || createRule.isPending,
              isBackDisabled: createRule.isPending,
              nextButtonProps: {
                ouiaId: DataTestIDs.CreateAlertRuleWizard.CreateButton,
                isLoading: createRule.isPending,
              },
            }}
          >
            <StepBody step="review">
              <ReviewWithEditLinks draft={draft} />
              {visibleSubmitError !== null && (
                <Alert
                  variant="danger"
                  isInline
                  title={t('The alert rule was not created')}
                  data-test={DataTestIDs.CreateAlertRuleWizard.SubmitError}
                >
                  {visibleSubmitError}
                </Alert>
              )}
            </StepBody>
          </WizardStep>
        </Wizard>
      </PageSection>
    </>
  );
};
