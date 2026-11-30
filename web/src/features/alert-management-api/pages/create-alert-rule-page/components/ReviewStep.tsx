import {
  Button,
  CodeBlock,
  CodeBlockCode,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Flex,
  FlexItem,
  Label,
  LabelGroup,
  Stack,
  Title,
} from '@patternfly/react-core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import {
  DURATION_UNIT_LABELS,
  PLATFORM_ALERTING_RULE,
  sourceOf,
  STEP_TITLES,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  ClassificationChoice,
  RuleDraft,
  StepId,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { labelEntries } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/labels';
import { SeverityBadge } from '@/shared/components/SeverityBadge';
import { DataTestIDs } from '@/shared/constants/data-test';

const describeChoice = (choice: ClassificationChoice<string>, t: TFunction): string => {
  switch (choice.mode) {
    case 'automatic':
      return t('Automatic');
    case 'from':
      return t('From label: {{label}}', { label: choice.labelName.trim() });
    default:
      return choice.value.trim();
  }
};

const describeFiring = ({ firing }: RuleDraft, t: TFunction): string =>
  firing.mode === 'immediately'
    ? t('Immediately')
    : t('{{amount}} {{unit}}', {
        amount: firing.amount.trim(),
        unit: t(DURATION_UNIT_LABELS[firing.unit]),
      });

const describeTarget = ({ placement }: RuleDraft, t: TFunction): string => {
  const { name, namespace } =
    placement.kind === 'platform'
      ? PLATFORM_ALERTING_RULE
      : { name: placement.prometheusRuleName, namespace: placement.namespace };
  return t('{{name}} (namespace: {{namespace}})', {
    name: name.trim(),
    namespace: namespace.trim(),
  });
};

const Section = ({
  title,
  step,
  onEdit,
  children,
}: {
  title: string;
  step: StepId;
  onEdit: (step: StepId) => void;
  children: React.ReactNode;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Stack hasGutter data-test={`${DataTestIDs.CreateAlertRuleWizard.ReviewSection}-${step}`}>
      <Flex
        justifyContent={{ default: 'justifyContentSpaceBetween' }}
        alignItems={{ default: 'alignItemsCenter' }}
      >
        <FlexItem>
          <Title headingLevel="h3">{t(title)}</Title>
        </FlexItem>
        <FlexItem>
          <Button variant="link" isInline onClick={() => onEdit(step)}>
            {t('Edit step')}
          </Button>
        </FlexItem>
      </Flex>
      <DescriptionList isHorizontal>{children}</DescriptionList>
    </Stack>
  );
};

const Item = ({ term, children }: { term: string; children: React.ReactNode }) => {
  return (
    <DescriptionListGroup>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDescription>{children}</DescriptionListDescription>
    </DescriptionListGroup>
  );
};

export const ReviewStep = ({
  draft,
  onEdit,
}: {
  draft: RuleDraft;
  onEdit: (step: StepId) => void;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const labels = labelEntries(draft.labelsText);

  return (
    <Stack hasGutter>
      <Section title={STEP_TITLES.details} step="details" onEdit={onEdit}>
        <Item term={t('Alert name')}>{draft.alertName.trim()}</Item>
        <Item term={t('Expression')}>
          <CodeBlock>
            <CodeBlockCode>{draft.expression.trim()}</CodeBlockCode>
          </CodeBlock>
        </Item>
        <Item term={t('For')}>{describeFiring(draft, t)}</Item>
        <Item term={t('Severity')}>
          <SeverityBadge severity={draft.severity} />
        </Item>
        <Item term={t('Alert scope')}>{describeChoice(draft.layer, t)}</Item>
        <Item term={t('Affected component')}>{describeChoice(draft.component, t)}</Item>
        <Item term={t('Source')}>
          {sourceOf(draft.placement) === 'platform' ? t('Platform') : t('User')}
        </Item>
        <Item term={t('Append to')}>{describeTarget(draft, t)}</Item>
      </Section>

      <Section title={STEP_TITLES.metadata} step="metadata" onEdit={onEdit}>
        <Item term={t('Summary')}>{draft.annotations.summary.trim()}</Item>
        <Item term={t('Description')}>{draft.annotations.description.trim() || '—'}</Item>
        <Item term={t('Labels')}>
          {labels.length === 0 ? (
            '—'
          ) : (
            <LabelGroup aria-label={t('Labels')}>
              {labels.map((label) => (
                <Label key={label} isCompact color="grey">
                  {label}
                </Label>
              ))}
            </LabelGroup>
          )}
        </Item>
        <Item term={t('Runbook URL')}>{draft.annotations.runbookUrl?.trim() || '—'}</Item>
      </Section>
    </Stack>
  );
};
