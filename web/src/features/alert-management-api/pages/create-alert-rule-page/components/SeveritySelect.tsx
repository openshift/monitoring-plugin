import {
  Flex,
  FlexItem,
  FormGroup,
  MenuToggle,
  Select,
  SelectList,
  SelectOption,
} from '@patternfly/react-core';
import type { MenuToggleElement } from '@patternfly/react-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FieldError } from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import { SEVERITIES } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  RuleDraft,
  Severity,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { validateSeverity } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { SeverityIcon } from '@/shared/components/SeverityBadge';
import { DataTestIDs } from '@/shared/constants/data-test';
import { getSeverityColors } from '@/shared/utils/alerts/formatting';
import { startCase } from '@/shared/utils/strings';

const SEVERITY_ERROR_ID = 'create-alert-rule-severity-error';

const SeverityLabel = ({ severity }: { severity: Severity }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Flex alignItems={{ default: 'alignItemsCenter' }} gap={{ default: 'gapSm' }}>
      <FlexItem>
        <SeverityIcon severity={severity} color={getSeverityColors(severity).textColor} />
      </FlexItem>
      <FlexItem>{t(startCase(severity))}</FlexItem>
    </Flex>
  );
};

export const SeveritySelect = ({
  draft,
  onChange,
  showErrors,
}: {
  draft: RuleDraft;
  onChange: DraftUpdate;
  showErrors: boolean;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [isOpen, setIsOpen] = useState(false);
  const severityError =
    showErrors || draft.severity !== '' ? validateSeverity(draft.severity) : null;

  return (
    <FormGroup label={t('Severity')} isRequired fieldId="create-alert-rule-severity">
      <Select
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        selected={draft.severity}
        onSelect={(_event, severity) => {
          onChange('severity', severity as RuleDraft['severity']);
          setIsOpen(false);
        }}
        toggle={(toggleRef: React.Ref<MenuToggleElement>) => (
          <MenuToggle
            ref={toggleRef}
            id="create-alert-rule-severity"
            data-test={DataTestIDs.CreateAlertRuleWizard.SeveritySelect}
            onClick={() => setIsOpen((open) => !open)}
            isExpanded={isOpen}
            isFullWidth
            status={severityError !== null ? 'danger' : undefined}
            aria-invalid={severityError !== null}
            aria-describedby={severityError !== null ? SEVERITY_ERROR_ID : undefined}
          >
            {draft.severity === '' ? (
              t('Select a severity')
            ) : (
              <SeverityLabel severity={draft.severity} />
            )}
          </MenuToggle>
        )}
      >
        <SelectList>
          {SEVERITIES.map((severity) => (
            <SelectOption key={severity} value={severity} id={`severity-option-${severity}`}>
              <SeverityLabel severity={severity} />
            </SelectOption>
          ))}
        </SelectList>
      </Select>
      <FieldError id={SEVERITY_ERROR_ID} message={severityError} />
    </FormGroup>
  );
};
