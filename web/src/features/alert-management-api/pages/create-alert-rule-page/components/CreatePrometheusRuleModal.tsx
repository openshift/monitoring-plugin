import { useActiveNamespace } from '@openshift-console/dynamic-plugin-sdk';
import {
  Button,
  Form,
  FormGroup,
  MenuToggle,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalVariant,
  Popover,
  Select,
  SelectList,
  SelectOption,
  TextInput,
} from '@patternfly/react-core';
import type { MenuToggleElement } from '@patternfly/react-core';
import { OutlinedQuestionCircleIcon } from '@patternfly/react-icons';
import { useState } from 'react';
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
  const [touched, setTouched] = useState(false);

  const fallbackNamespace =
    defaultNamespace !== ''
      ? defaultNamespace
      : namespaces.includes(activeNamespace)
        ? activeNamespace
        : '';
  const selectedNamespace = namespace === '' ? fallbackNamespace : namespace;

  const nameError: RuleMessage | null = validatePrometheusRuleName(name);
  const visibleNameError = touched || name !== '' ? nameError : null;

  const add = () => {
    if (nameError !== null || selectedNamespace === '') {
      setTouched(true);
      return;
    }
    onAdd(selectedNamespace, name.trim());
  };

  return (
    <Modal
      isOpen
      variant={ModalVariant.small}
      onClose={onClose}
      aria-labelledby="create-prometheus-rule-title"
    >
      <ModalHeader
        title={t('Create a new Prometheus Rule')}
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
              onBlur={() => setTouched(true)}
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
              onOpenChange={setIsProjectOpen}
              // The modal hides its siblings from assistive tech; keep the
              // menu inside the dialog instead of portalling it to the body.
              popperProps={{ appendTo: 'inline' }}
              selected={selectedNamespace}
              onSelect={(_event, value) => {
                if (typeof value === 'string') {
                  setNamespace(value);
                }
                setIsProjectOpen(false);
              }}
              shouldFocusToggleOnSelect
              toggle={(toggleRef: React.Ref<MenuToggleElement>) => (
                <MenuToggle
                  ref={toggleRef}
                  id="create-prometheus-rule-project"
                  data-test={DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect}
                  isExpanded={isProjectOpen}
                  isFullWidth
                  isInForm
                  aria-describedby={selectedNamespace === '' ? PROJECT_ERROR_ID : undefined}
                  onClick={() => setIsProjectOpen((open) => !open)}
                >
                  {selectedNamespace === '' ? t('Select a project') : selectedNamespace}
                </MenuToggle>
              )}
            >
              <SelectList>
                {isLoading && <SelectOption isDisabled>{t('Loading projects')}</SelectOption>}
                {!isLoading && !isError && namespaces.length === 0 && (
                  <SelectOption isDisabled>{t('No projects found')}</SelectOption>
                )}
                {namespaces.map((project) => (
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
            {touched && selectedNamespace === '' && (
              <FieldError id={PROJECT_ERROR_ID} message="A namespace is required" />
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
