import { useActiveNamespace } from '@openshift-console/dynamic-plugin-sdk';
import {
  Button,
  Form,
  FormGroup,
  MenuSearch,
  MenuSearchInput,
  MenuToggle,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalVariant,
  Popover,
  SearchInput,
  Select,
  SelectList,
  SelectOption,
  TextInput,
} from '@patternfly/react-core';
import type { MenuToggleElement } from '@patternfly/react-core';
import { OutlinedQuestionCircleIcon } from '@patternfly/react-icons';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  FieldError,
  FieldHelp,
  FieldNote,
} from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import { useNamespaceOptions } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useNamespaceOptions';
import type { RuleMessage } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { validatePrometheusRuleName } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { DataTestIDs } from '@/shared/constants/data-test';

const NAME_ERROR_ID = 'create-prometheus-rule-name-error';
const PROJECT_ERROR_ID = 'create-prometheus-rule-project-error';
const FOCUS_TRAP_ID = 'create-prometheus-rule-focus-trap';
const PROJECT_TOGGLE_ID = 'create-prometheus-rule-project';

type CreatePrometheusRuleModalProps = {
  defaultNamespace: string;
  onAdd: (namespace: string, name: string) => void;
  onClose: () => void;
};

export const CreatePrometheusRuleModal = ({
  defaultNamespace,
  onAdd,
  onClose,
}: CreatePrometheusRuleModalProps) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { namespaces, isLoading, isError, refetch } = useNamespaceOptions();
  const [activeNamespace] = useActiveNamespace();
  const [name, setName] = useState('');
  // '' means no explicit choice yet; the staged or active project shows until
  // the user picks one, and the projects list may still be loading.
  const [namespace, setNamespace] = useState('');
  const [isProjectOpen, setIsProjectOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');
  const projectSearchRef = useRef<HTMLInputElement>(null);
  // Per field: blurring one field must not mark the other invalid.
  const [nameTouched, setNameTouched] = useState(false);
  const [projectTouched, setProjectTouched] = useState(false);

  // Only a project the loaded list offers is selectable, so a stale staged or
  // active project cannot enable Add while the list is loading or after it
  // changed.
  const fallbackNamespace = namespaces.includes(defaultNamespace)
    ? defaultNamespace
    : namespaces.includes(activeNamespace)
      ? activeNamespace
      : '';
  const selectedNamespace = namespaces.includes(namespace) ? namespace : fallbackNamespace;

  const projectQuery = projectSearch.trim().toLowerCase();
  const visibleProjects =
    projectQuery === ''
      ? namespaces
      : namespaces.filter((project) => project.toLowerCase().includes(projectQuery));

  const setProjectOpen = (open: boolean) => {
    setIsProjectOpen(open);
    if (!open) {
      setProjectSearch('');
    }
  };

  const ruleName = name.trim();
  const nameError: RuleMessage | null = validatePrometheusRuleName(ruleName);
  const visibleNameError = nameTouched || name !== '' ? nameError : null;
  const projectError: RuleMessage | null =
    selectedNamespace === '' ? 'A project is required' : null;
  const visibleProjectError = projectTouched ? projectError : null;

  const add = () => {
    if (nameError !== null || selectedNamespace === '') {
      setNameTouched(true);
      setProjectTouched(true);
      return;
    }
    onAdd(selectedNamespace, ruleName);
  };

  return (
    <Modal
      isOpen
      variant={ModalVariant.small}
      onClose={onClose}
      aria-labelledby="create-prometheus-rule-title"
      focusTrapId={FOCUS_TRAP_ID}
      onEscapePress={() => {
        if (isProjectOpen) {
          setProjectOpen(false);
          document.getElementById(PROJECT_TOGGLE_ID)?.focus();
          return;
        }
        onClose();
      }}
    >
      <ModalHeader
        title={t('Create a new PrometheusRule')}
        labelId="create-prometheus-rule-title"
        description={t('Provide the basic details for your new PrometheusRule Custom Resource.')}
        help={
          <Popover
            bodyContent={t(
              'A PrometheusRule Custom Resource groups alerting rules that Prometheus evaluates for the chosen project.',
            )}
          >
            <Button
              variant="plain"
              aria-label={t('More info for PrometheusRule')}
              icon={<OutlinedQuestionCircleIcon />}
            />
          </Popover>
        }
      />
      <ModalBody>
        <Form>
          <FormGroup
            label={t('PrometheusRule Name')}
            labelHelp={
              <FieldHelp field={t('PrometheusRule Name')}>
                {t('The name must be a valid DNS subdomain name.')}
              </FieldHelp>
            }
            isRequired
            fieldId="create-prometheus-rule-name"
          >
            <TextInput
              id="create-prometheus-rule-name"
              data-test={DataTestIDs.CreateAlertRuleWizard.PrometheusRuleNameInput}
              value={name}
              onChange={(_event, value) => setName(value)}
              onBlur={() => setNameTouched(true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  add();
                }
              }}
              isRequired
              validated={visibleNameError !== null ? 'error' : 'default'}
              aria-describedby={visibleNameError !== null ? NAME_ERROR_ID : undefined}
              placeholder={t('e.g., api-gateway-alerts')}
              autoFocus
            />
            <FieldNote>
              {t(
                'A unique, descriptive name for your new PrometheusRule resource within its chosen project.',
              )}
            </FieldNote>
            <FieldError id={NAME_ERROR_ID} message={visibleNameError} />
          </FormGroup>
          <FormGroup
            label={t('Project')}
            labelHelp={
              <FieldHelp field={t('Project')}>
                {t('Only projects you have permission to see are listed.')}
              </FieldHelp>
            }
            isRequired
            fieldId="create-prometheus-rule-project"
          >
            <Select
              aria-label={t('Project')}
              isOpen={isProjectOpen}
              onOpenChange={setProjectOpen}
              onOpenChangeKeys={['Escape']}
              // The modal aria-hides every body child without a popper
              // placement, so the menu must stay inside the dialog's focus
              // trap. Appending it there instead of the modal body also keeps
              // it out of the body's scroll area.
              popperProps={{
                appendTo: () => document.getElementById(FOCUS_TRAP_ID) ?? document.body,
                preventOverflow: true,
              }}
              maxMenuHeight="min(40vh, 32rem)"
              selected={selectedNamespace}
              onSelect={(_event, value) => {
                if (typeof value === 'string') {
                  setNamespace(value);
                }
                setProjectOpen(false);
              }}
              shouldFocusToggleOnSelect
              toggle={(toggleRef: React.Ref<MenuToggleElement>) => (
                <MenuToggle
                  ref={toggleRef}
                  id={PROJECT_TOGGLE_ID}
                  data-test={DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect}
                  isExpanded={isProjectOpen}
                  isFullWidth
                  isInForm
                  status={visibleProjectError !== null ? 'danger' : undefined}
                  aria-invalid={visibleProjectError !== null}
                  aria-required={true}
                  aria-describedby={visibleProjectError !== null ? PROJECT_ERROR_ID : undefined}
                  onClick={() => setProjectOpen(!isProjectOpen)}
                  onBlur={() => setProjectTouched(true)}
                  onKeyDown={(event) => {
                    // The menu is appended after the dialog box, so Tab cannot
                    // reach the search field by DOM order; focus it explicitly.
                    if (isProjectOpen && event.key === 'Tab' && !event.shiftKey) {
                      event.preventDefault();
                      projectSearchRef.current?.focus();
                    }
                  }}
                >
                  {selectedNamespace === '' ? t('Select a project') : selectedNamespace}
                </MenuToggle>
              )}
            >
              <MenuSearch>
                <MenuSearchInput>
                  <SearchInput
                    ref={projectSearchRef}
                    id="create-prometheus-rule-project-search"
                    aria-label={t('Find a project')}
                    placeholder={t('Find a project')}
                    value={projectSearch}
                    onChange={(_event, value) => setProjectSearch(value)}
                    onClear={() => setProjectSearch('')}
                    resetButtonLabel={t('Reset')}
                  />
                </MenuSearchInput>
              </MenuSearch>
              <SelectList>
                {isLoading && <SelectOption isDisabled>{t('Loading projects')}</SelectOption>}
                {!isLoading && !isError && namespaces.length === 0 && (
                  <SelectOption isDisabled>{t('No projects found')}</SelectOption>
                )}
                {!isLoading &&
                  !isError &&
                  namespaces.length > 0 &&
                  visibleProjects.length === 0 && (
                    <SelectOption isDisabled>{t('No results found')}</SelectOption>
                  )}
                {visibleProjects.map((project) => (
                  <SelectOption
                    key={project}
                    value={project}
                    isSelected={project === selectedNamespace}
                  >
                    {project}
                  </SelectOption>
                ))}
              </SelectList>
            </Select>
            <FieldNote>
              {t('The Kubernetes namespace where this new PrometheusRule will be deployed.')}
            </FieldNote>
            {visibleProjectError !== null && (
              <FieldError id={PROJECT_ERROR_ID} message={visibleProjectError} />
            )}
            {isError && (
              <Button variant="link" isInline onClick={() => void refetch()}>
                {t('Retry loading projects')}
              </Button>
            )}
          </FormGroup>
        </Form>
      </ModalBody>
      <ModalFooter>
        <Button
          variant="primary"
          isDisabled={nameError !== null || selectedNamespace === ''}
          onClick={add}
          data-test={DataTestIDs.CreateAlertRuleWizard.PrometheusRuleAddButton}
        >
          {t('Add')}
        </Button>
        <Button
          variant="link"
          onClick={onClose}
          data-test={DataTestIDs.CreateAlertRuleWizard.PrometheusRuleCancelButton}
        >
          {t('Cancel')}
        </Button>
      </ModalFooter>
    </Modal>
  );
};
