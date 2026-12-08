import { K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';
import {
  Button,
  Content,
  ContentVariants,
  EmptyState,
  EmptyStateActions,
  EmptyStateBody,
  EmptyStateFooter,
  Flex,
  FlexItem,
  SearchInput,
  Spinner,
} from '@patternfly/react-core';
import { SearchIcon } from '@patternfly/react-icons';
import { type FC, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CapabilitiesCatalog } from '@/features/overview/components/capabilities/CapabilitiesCatalog';
import { ObservabilityCapability } from '@/features/overview/types/types';
import { filterCapabilities } from '@/features/overview/utils/filter-capabilities';
import { DataTestIDs } from '@/shared/constants/data-test';

type CapabilitiesSectionProps = {
  capabilities: ObservabilityCapability[];
  monitoringPlugin: K8sResourceKind;
  loaded: boolean;
};

export const CapabilitiesSection: FC<CapabilitiesSectionProps> = ({
  capabilities,
  monitoringPlugin,
  loaded,
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [searchQuery, setSearchQuery] = useState('');

  const visibleCapabilities = useMemo(
    () => filterCapabilities(capabilities, searchQuery),
    [capabilities, searchQuery],
  );

  const renderContent = () => {
    if (!loaded) {
      return (
        <div data-test={DataTestIDs.OverviewPage.InstalledLoading}>
          <Spinner size="lg" aria-label={t('Loading capabilities')} />
        </div>
      );
    }
    if (searchQuery.trim() && visibleCapabilities.length === 0) {
      return (
        <EmptyState
          titleText={t('No results found')}
          headingLevel="h3"
          icon={SearchIcon}
          data-test={DataTestIDs.OverviewPage.CapabilitiesNoResults}
        >
          <EmptyStateBody>
            {t('No capabilities match your search. Clear the search and try again.')}
          </EmptyStateBody>
          <EmptyStateFooter>
            <EmptyStateActions>
              <Button variant="link" onClick={() => setSearchQuery('')}>
                {t('Clear search')}
              </Button>
            </EmptyStateActions>
          </EmptyStateFooter>
        </EmptyState>
      );
    }
    return (
      <CapabilitiesCatalog capabilities={visibleCapabilities} monitoringPlugin={monitoringPlugin} />
    );
  };

  return (
    <Flex
      direction={{ default: 'column' }}
      spaceItems={{ default: 'spaceItemsMd' }}
      data-test={DataTestIDs.OverviewPage.CapabilitiesSection}
    >
      <FlexItem>
        <Flex spaceItems={{ default: 'spaceItemsMd' }} alignItems={{ default: 'alignItemsCenter' }}>
          <FlexItem>
            <Content component={ContentVariants.h2}>{t('Capabilities')}</Content>
          </FlexItem>
          <FlexItem>
            <SearchInput
              placeholder={t('Search capabilities')}
              aria-label={t('Search capabilities')}
              value={searchQuery}
              onChange={(_event, value) => setSearchQuery(value)}
              onClear={() => setSearchQuery('')}
              data-test={DataTestIDs.OverviewPage.CapabilitiesSearch}
            />
          </FlexItem>
        </Flex>
      </FlexItem>
      <FlexItem>{renderContent()}</FlexItem>
    </Flex>
  );
};
