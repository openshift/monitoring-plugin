import {
  Alert,
  Button,
  FormGroup,
  MenuSearch,
  MenuSearchInput,
  MenuToggle,
  SearchInput,
  Select,
  SelectGroup,
  SelectList,
  SelectOption,
} from '@patternfly/react-core';
import type { MenuToggleElement } from '@patternfly/react-core';
import { PlusCircleIcon } from '@patternfly/react-icons';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CreatePrometheusRuleModal } from '@/features/alert-management-api/pages/create-alert-rule-page/components/CreatePrometheusRuleModal';
import {
  FieldError,
  FieldNote,
} from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import { usePrometheusRuleTargets } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/usePrometheusRuleTargets';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import type { PrometheusRulePlacement } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { filterPrometheusRuleGroups } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';
import { validatePlacement } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import type { RuleMessage } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { DataTestIDs } from '@/shared/constants/data-test';
import { useBoolean } from '@/shared/hooks/useBoolean';

const CREATE_NEW_RULE = 'create-new-rule';
const ERROR_ID = 'create-alert-rule-prometheus-rule-error';

// DNS subdomain names cannot contain '/', so it separates namespace and name.
const optionValue = (namespace: string, name: string) => `${namespace}/${name}`;

export const PrometheusRulePicker = ({
  placement,
  onChange,
}: {
  placement: PrometheusRulePlacement;
  onChange: DraftUpdate;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { value: isOpen, setValue: setIsOpen } = useBoolean();
  const [search, setSearch] = useState('');
  const { value: isCreateOpen, setValue: setIsCreateOpen } = useBoolean();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const {
    groups,
    isLoading,
    error: loadError,
    failedProjects,
    projectCount,
    refetch,
  } = usePrometheusRuleTargets();
  const projectsFailed = loadError === 'namespaces';
  const allProjectsFailed = projectCount > 0 && failedProjects.length === projectCount;
  const rulesFailed = loadError === 'rules' || allProjectsFailed;
  const someProjectsFailed = !rulesFailed && failedProjects.length > 0;

  const placementError: RuleMessage | null = validatePlacement(placement);
  const selectedValue =
    placement.namespace !== '' && placement.prometheusRuleName !== ''
      ? optionValue(placement.namespace, placement.prometheusRuleName)
      : '';
  const selectedText =
    selectedValue === ''
      ? t('Select a PrometheusRule')
      : t('{{name}} (namespace: {{namespace}})', {
          name: placement.prometheusRuleName,
          namespace: placement.namespace,
        });
  const visibleGroups = filterPrometheusRuleGroups(groups, search);
  const showEmpty = !isLoading && !projectsFailed && !rulesFailed && visibleGroups.length === 0;

  const setOpenState = (open: boolean) => {
    setIsOpen(open);
    if (!open) {
      setSearch('');
    }
  };

  const selectOption = (value: string) => {
    const [namespace, ...name] = value.split('/');
    onChange('placement', {
      kind: 'prometheus-rule',
      namespace,
      prometheusRuleName: name.join('/'),
    });
    setOpenState(false);
  };

  return (
    <FormGroup label={t('PrometheusRule')} isRequired fieldId="create-alert-rule-prometheus-rule">
      <Select
        aria-label={t('PrometheusRule')}
        isOpen={isOpen}
        onOpenChange={setOpenState}
        // Tab must reach the search field, so only Escape closes the menu.
        onOpenChangeKeys={['Escape']}
        onSelect={(_event, value) => {
          if (typeof value !== 'string') {
            return;
          }
          if (value === CREATE_NEW_RULE) {
            setOpenState(false);
            setIsCreateOpen(true);
            return;
          }
          selectOption(value);
        }}
        selected={selectedValue}
        shouldFocusToggleOnSelect
        toggle={(toggleRef: React.Ref<MenuToggleElement>) => (
          <MenuToggle
            ref={toggleRef}
            id="create-alert-rule-prometheus-rule"
            data-test={DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect}
            isExpanded={isOpen}
            isFullWidth
            isInForm
            status={placementError !== null ? 'danger' : undefined}
            aria-invalid={placementError !== null}
            aria-describedby={placementError !== null ? ERROR_ID : undefined}
            onClick={() => setOpenState(!isOpen)}
            onKeyDown={(event) => {
              // The menu is portalled to the body, so Tab cannot reach the
              // search field by DOM order; move focus there explicitly.
              if (isOpen && event.key === 'Tab' && !event.shiftKey) {
                event.preventDefault();
                searchInputRef.current?.focus();
              }
            }}
          >
            {selectedText}
          </MenuToggle>
        )}
      >
        <MenuSearch>
          <MenuSearchInput>
            <SearchInput
              ref={searchInputRef}
              id="create-alert-rule-prometheus-rule-search"
              data-test={DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSearch}
              aria-label={t('Find by name or project')}
              placeholder={t('Find by name or project')}
              resetButtonLabel={t('Reset')}
              value={search}
              onChange={(_event, value) => setSearch(value)}
              onClear={() => setSearch('')}
            />
          </MenuSearchInput>
        </MenuSearch>
        <SelectList>
          <SelectOption
            value={CREATE_NEW_RULE}
            data-test={DataTestIDs.CreateAlertRuleWizard.CreatePrometheusRuleOption}
            icon={<PlusCircleIcon />}
          >
            {t('Create a new PrometheusRule')}
          </SelectOption>
        </SelectList>
        {(isLoading || showEmpty) && (
          <SelectList>
            {isLoading && <SelectOption isDisabled>{t('Loading PrometheusRules')}</SelectOption>}
            {showEmpty && <SelectOption isDisabled>{t('No PrometheusRules found')}</SelectOption>}
          </SelectList>
        )}
        {visibleGroups.map((group) => (
          <SelectGroup key={group.namespace} label={group.namespace}>
            <SelectList aria-label={group.namespace}>
              {group.rules.map((rule) => (
                <SelectOption
                  key={optionValue(rule.namespace, rule.name)}
                  value={optionValue(rule.namespace, rule.name)}
                  isSelected={optionValue(rule.namespace, rule.name) === selectedValue}
                >
                  {rule.name}
                </SelectOption>
              ))}
            </SelectList>
          </SelectGroup>
        ))}
      </Select>
      {projectsFailed && (
        <Alert isInline variant="danger" title={t('Projects could not be loaded.')}>
          <Button variant="link" isInline onClick={refetch}>
            {t('Retry')}
          </Button>
        </Alert>
      )}
      {rulesFailed && (
        <Alert isInline variant="danger" title={t('PrometheusRules could not be loaded.')}>
          <Button variant="link" isInline onClick={refetch}>
            {t('Retry')}
          </Button>
        </Alert>
      )}
      {someProjectsFailed && (
        <Alert isInline variant="warning" title={t('Some PrometheusRules could not be listed.')} />
      )}
      <FieldNote>
        {t('The location cannot be changed later without recreating the alert.')}
      </FieldNote>
      <FieldError id={ERROR_ID} message={placementError} />
      {isCreateOpen && (
        <CreatePrometheusRuleModal
          defaultNamespace={placement.namespace}
          onAdd={(namespace, name) => {
            onChange('placement', {
              kind: 'prometheus-rule',
              namespace,
              prometheusRuleName: name,
            });
            setIsCreateOpen(false);
          }}
          onClose={() => setIsCreateOpen(false)}
        />
      )}
    </FormGroup>
  );
};
