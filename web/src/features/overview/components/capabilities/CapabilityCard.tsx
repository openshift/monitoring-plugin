import { K8sResourceKind, useActiveNamespace } from '@openshift-console/dynamic-plugin-sdk';
import {
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  CardTitle,
  Content,
  ExpandableSection,
  Flex,
  FlexItem,
  Icon,
  Label,
  List,
  ListItem,
  Stack,
  StackItem,
  Tooltip,
} from '@patternfly/react-core';
import {
  RhUiCheckCircleFillIcon,
  RhUiErrorFillIcon,
  RhUiInProgressIcon,
  RhUiMinusCircleFillIcon,
} from '@patternfly/react-icons';
import { isEmpty } from 'lodash-es';
import { type FC, Fragment, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { COO_ID, RequirementGroupVersionKinds } from '@/features/overview/constants/const';
import {
  CapabilityStatus,
  ObservabilityCapability,
  RequiredConfig,
  RequiredConfigType,
  RequiredOperator,
  RequirementKind,
  RequirementStatus,
} from '@/features/overview/types/types';
import {
  editResourceKindPath,
  getCreateResourceURL,
  getNewPluginURL,
  getOperatorCatalogURL,
  groupVersionKindToPath,
  isPlatformOperator,
} from '@/features/overview/utils/services-utils';
import { ExternalLink } from '@/shared/console/utils/Link';
import { DataTestIDs } from '@/shared/constants/data-test';

const missingIcon = (
  <RhUiMinusCircleFillIcon style={{ color: 'var(--pf-t--global--icon--color--disabled)' }} />
);

const renderRequirementIcon = (status: RequirementStatus, requiredMissing: boolean) => {
  if (requiredMissing) {
    return missingIcon;
  }
  switch (status) {
    case RequirementStatus.Success:
      return (
        <Icon status="success">
          <RhUiCheckCircleFillIcon />
        </Icon>
      );
    case RequirementStatus.Progressing:
      return (
        <Icon status="info">
          <RhUiInProgressIcon />
        </Icon>
      );
    case RequirementStatus.Degraded:
      return (
        <Icon status="danger">
          <RhUiErrorFillIcon />
        </Icon>
      );
    case RequirementStatus.Missing:
      return missingIcon;
  }
};

export type CapabilityCardProps = {
  capability: ObservabilityCapability;
  monitoringPlugin: K8sResourceKind;
};

export const CapabilityCard: FC<CapabilityCardProps> = ({ capability, monitoringPlugin }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  const [isRequirementsExpanded, setIsRequirementsExpanded] = useState(false);
  const hasRequirements =
    !isEmpty(capability.requiredOperators) || !isEmpty(capability.requiredConfigs);

  const [activeNamespace] = useActiveNamespace();

  const coo = capability.requiredOperators.find((capability) => capability.id === COO_ID)?.csv;

  const statusLabel = useMemo(() => {
    switch (capability.status) {
      case CapabilityStatus.Ready:
        return (
          <Label color="green" isCompact icon={<RhUiCheckCircleFillIcon />}>
            {t('Ready')}
          </Label>
        );
      case CapabilityStatus.Failed:
        return (
          <Label color="red" isCompact icon={<RhUiErrorFillIcon />}>
            {t('Failed')}
          </Label>
        );
      case CapabilityStatus.Installing:
        return (
          <Label color="blue" isCompact icon={<RhUiInProgressIcon />}>
            {t('Installing')}
          </Label>
        );
      case CapabilityStatus.Partial:
        return <Label isCompact>{t('Partial setup')}</Label>;
      case CapabilityStatus.NotSetUp:
        return <Label isCompact>{t('Not set up')}</Label>;
      default:
        return null;
    }
  }, [capability, t]);

  const renderRequiredItem = (
    status: RequirementStatus,
    title: string,
    requiredMissing: boolean,
  ) => (
    <Flex spaceItems={{ default: 'spaceItemsSm' }} flexWrap={{ default: 'nowrap' }}>
      <FlexItem>{renderRequirementIcon(status, requiredMissing)}</FlexItem>
      <FlexItem>
        <Content>{title}</Content>
      </FlexItem>
    </Flex>
  );

  const renderOperatorLink = (operator: RequiredOperator) => {
    if (operator.clusterOperator?.metadata) {
      // Platform operators ship with OpenShift, so there is nothing to install.
      return (
        <Link
          className="pf-v6-u-ml-lg"
          to={
            `/k8s/cluster/${groupVersionKindToPath(operator.groupVersionKind)}/` +
            `${operator.clusterOperator.metadata.name}`
          }
        >
          {t('Details')}
        </Link>
      );
    }

    if (isPlatformOperator(operator)) {
      return null;
    }

    if (operator.status === RequirementStatus.Missing) {
      return (
        <Link className="pf-v6-u-ml-lg" to={getOperatorCatalogURL(operator)}>
          {t('Install')}
        </Link>
      );
    }

    if (operator.csv?.metadata) {
      const path =
        `/k8s/ns/${operator.csv.metadata.namespace}/` +
        `${groupVersionKindToPath(operator.groupVersionKind)}/` +
        `${operator.csv.metadata.name}`;

      return (
        <Link className="pf-v6-u-ml-lg" to={path}>
          {t('Details')}
        </Link>
      );
    }

    if (operator.subscription) {
      const path =
        `/k8s/ns/${operator.subscription.metadata.namespace}/` +
        `${groupVersionKindToPath(RequirementGroupVersionKinds[RequirementKind.Subscription])}/` +
        `${operator.subscription.metadata.name}`;

      return (
        <Link className="pf-v6-u-ml-lg" to={path}>
          {t('Installing')}
        </Link>
      );
    }
    return null;
  };

  const getOwningOperator = (config: RequiredConfig) =>
    capability.requiredOperators.find((operator) => operator.id === config.requiredOperatorId);

  const getConfigPath = (config: RequiredConfig): string | undefined => {
    // The resource type only exists once its operator is installed.
    if (
      config.requiredOperatorId &&
      getOwningOperator(config)?.status !== RequirementStatus.Success
    ) {
      return undefined;
    }

    if (config.type === RequiredConfigType.CustomResource) {
      return getCreateResourceURL(config, capability.requiredOperators, activeNamespace);
    }

    if (config.type === RequiredConfigType.MonitoringFeature && monitoringPlugin) {
      const path = editResourceKindPath(monitoringPlugin);
      return path === '#' ? undefined : path;
    }

    // Otherwise a UIPlugin must be created, which requires COO.
    return coo ? getNewPluginURL(coo) : undefined;
  };

  const getConfigBlockedReason = (operator: RequiredOperator | undefined): string => {
    switch (operator?.status) {
      case undefined:
        return t('Install the required operator first.');
      case RequirementStatus.Missing:
        return t('Install the {{operator}} first.', { operator: operator.title });
      case RequirementStatus.Progressing:
        return t('Waiting for the {{operator}} to finish installing.', {
          operator: operator.title,
        });
      case RequirementStatus.Degraded:
        return t('The {{operator}} failed to install.', { operator: operator.title });
      default:
        return t('This configuration is not available yet.');
    }
  };

  const renderConfigLink = (config: RequiredConfig) => {
    const path = getConfigPath(config);
    if (path) {
      return (
        <Link className="pf-v6-u-ml-lg" to={path}>
          {t('Configure')}
        </Link>
      );
    }

    return (
      <Tooltip content={getConfigBlockedReason(getOwningOperator(config))}>
        <Button variant="link" isInline isAriaDisabled className="pf-v6-u-ml-lg">
          {t('Configure')}
        </Button>
      </Tooltip>
    );
  };

  return (
    <Card isFullHeight data-test={`${DataTestIDs.OverviewPage.CapabilityCard}-${capability.id}`}>
      <CardHeader>
        <CardTitle
          subtitle={
            !isEmpty(capability.requiredLabels) &&
            capability.requiredLabels.map((dependencyLabel, index) => (
              <Fragment key={dependencyLabel}>
                {index > 0 ? <span> · </span> : null}
                {dependencyLabel}
              </Fragment>
            ))
          }
        >
          <Flex
            spaceItems={{ default: 'spaceItemsSm' }}
            justifyContent={{ default: 'justifyContentSpaceBetween' }}
            flexWrap={{ default: 'nowrap' }}
          >
            <FlexItem>{capability.title}</FlexItem>
            <FlexItem>{statusLabel}</FlexItem>
          </Flex>
        </CardTitle>
      </CardHeader>
      <CardBody>
        <Stack hasGutter>
          <StackItem>
            <Content component="p">{capability.description}</Content>
          </StackItem>
          {hasRequirements ? (
            <StackItem>
              <ExpandableSection
                toggleText={
                  isRequirementsExpanded ? t('Hide requirements') : t('Show requirements')
                }
                isExpanded={isRequirementsExpanded}
                onToggle={(_event, expanded) => setIsRequirementsExpanded(expanded)}
                data-test={`${DataTestIDs.OverviewPage.CapabilityRequirements}-${capability.id}`}
              >
                <Stack hasGutter>
                  {!isEmpty(capability.requiredOperators) ? (
                    <StackItem>
                      <Content component="h4">{t('Required operators')}</Content>
                      <List isPlain>
                        {capability.requiredOperators.map((operator) => (
                          <ListItem key={operator.title}>
                            <Flex
                              direction={{ default: 'column' }}
                              spaceItems={{ default: 'spaceItemsXs' }}
                            >
                              <FlexItem>
                                {renderRequiredItem(operator.status, operator.title, false)}
                              </FlexItem>
                              {operator.status !== RequirementStatus.Success ? (
                                <FlexItem>{renderOperatorLink(operator)}</FlexItem>
                              ) : null}
                            </Flex>
                          </ListItem>
                        ))}
                      </List>
                    </StackItem>
                  ) : null}
                  {!isEmpty(capability.requiredConfigs) ? (
                    <StackItem>
                      <Content component="h4">{t('Configurations')}</Content>
                      <List isPlain>
                        {capability.requiredConfigs.map((config) => (
                          <ListItem key={config.title}>
                            <Flex
                              direction={{ default: 'column' }}
                              spaceItems={{ default: 'spaceItemsXs' }}
                            >
                              <FlexItem>
                                {renderRequiredItem(
                                  config.status,
                                  config.title,
                                  !config.isRequiredOperatorInstalled,
                                )}
                              </FlexItem>
                              {config.status !== RequirementStatus.Success ? (
                                <FlexItem>{renderConfigLink(config)}</FlexItem>
                              ) : null}
                            </Flex>
                          </ListItem>
                        ))}
                      </List>
                    </StackItem>
                  ) : null}
                </Stack>
              </ExpandableSection>
            </StackItem>
          ) : null}
        </Stack>
      </CardBody>
      <CardFooter>
        <ExternalLink href={capability.learnMoreUrl} text={t('Learn more')} />
      </CardFooter>
    </Card>
  );
};
