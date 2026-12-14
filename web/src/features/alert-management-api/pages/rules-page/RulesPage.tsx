import {
  Alert,
  Button,
  Divider,
  Flex,
  FlexItem,
  PageSection,
  Panel,
  PanelHeader,
  PanelMain,
  PanelMainBody,
  SearchInput,
  Title,
} from '@patternfly/react-core';
import { RhUiFilterFillIcon } from '@patternfly/react-icons';
import { InnerScrollContainer } from '@patternfly/react-table';
import type { ComponentProps } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';

import { SelectedFilters } from '@/features/alert-management-api/components/filters/SelectedFilters';
import { PageWithFilters } from '@/features/alert-management-api/components/layout/PageWithFilters';
import { PageWithSidepanel } from '@/features/alert-management-api/components/layout/PageWithSidepanel';
import { ManageColumnsButton } from '@/features/alert-management-api/components/table/ManageColumnsButton';
import { TableColumnsModal } from '@/features/alert-management-api/components/table/TableColumnsModal';
import { useAlertManagementData } from '@/features/alert-management-api/hooks/useAlertManagementData';
import { useAlertManagementSort } from '@/features/alert-management-api/hooks/useAlertManagementSort';
// The rules page hosts the rule details panel rather than navigating to a separate page.
// eslint-disable-next-line import/no-restricted-paths
import { RuleDetailsPanel } from '@/features/alert-management-api/pages/rule-details/RuleDetailsPanel';
import { RuleActionsDropdown } from '@/features/alert-management-api/pages/rules-page/components/RuleActionsDropdown';
import { RulesFilterPanel } from '@/features/alert-management-api/pages/rules-page/components/RulesFilterPanel';
import { RulesTable } from '@/features/alert-management-api/pages/rules-page/components/RulesTable';
import { useRuleDetailsSidebar } from '@/features/alert-management-api/pages/rules-page/hooks/useRuleDetailsSidebar';
import {
  defaultRuleColumns,
  defaultRuleFilters,
  filterRules,
  parseRuleColumns,
  requiredRuleColumns,
  ruleColumns,
  ruleFilterLabels,
  ruleLabel,
  toManagedRule,
} from '@/features/alert-management-api/pages/rules-page/utils/rules';
import type { RuleFilterKey, RuleFilters } from '@/features/alert-management-api/types/types';
import {
  parseFilterParams,
  serializeFilterParams,
} from '@/features/alert-management-api/utils/filter-params';
import { defaultRuleSort, sortRules } from '@/features/alert-management-api/utils/sort-rules';
import { CREATE_ALERT_RULE_PATH } from '@/features/alert-management-api/utils/urls';
import { useTablePagination } from '@/shared/components/table/hooks/useTablePagination';
import { TablePagination } from '@/shared/components/table/TablePagination';
import { AccessDenied } from '@/shared/console/console-shared/src/components/empty-state/AccessDenied';
import { LoadingBox } from '@/shared/console/console-shared/src/components/loading/LoadingBox';
import { DataTestIDs } from '@/shared/constants/data-test';
import { QueryParams } from '@/shared/constants/query-params';
import { getSeverityColors } from '@/shared/utils/alerts/formatting';
import { startCase } from '@/shared/utils/strings';

const filterKeys = Object.keys(ruleFilterLabels) as RuleFilterKey[];
const filtersId = 'alert-rule-filters';

// Button's component prop does not forward router props, so bind the route here.
const CreateAlertRuleLink = (props: ComponentProps<typeof Link>) => (
  <Link {...props} to={CREATE_ALERT_RULE_PATH} />
);

export function AlertRulesManagementPage() {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { data, rulesQuery, alertsQuery, silencesQuery } = useAlertManagementData();
  const isLoading = rulesQuery.isLoading || alertsQuery.isLoading || silencesQuery.isLoading;
  const error = rulesQuery.error ?? alertsQuery.error;
  const [params, setParams] = useSearchParams();

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const pagination = useTablePagination({ perPage: 20 });
  const { page, perPage, setPage } = pagination;

  const filters = useMemo(
    () => parseFilterParams(params, defaultRuleFilters, filterKeys),
    [params],
  );

  const columns = parseRuleColumns(params.get(QueryParams.Columns));

  const { sort, setSort } = useAlertManagementSort(columns, defaultRuleSort);
  const { column, direction } = sort;

  const managedRules = useMemo(() => (data?.rules ?? []).map(toManagedRule), [data?.rules]);

  const { selectedRule, closeRuleDetails } = useRuleDetailsSidebar(data ? managedRules : undefined);

  const filteredRules = useMemo(
    () => sortRules(filterRules(managedRules, filters), { column, direction }),
    [managedRules, filters, column, direction],
  );

  const pageRules = filteredRules.slice((page - 1) * perPage, page * perPage);

  // Update all filters to new values, move to page one and reset selection
  const setFilters = (filters: RuleFilters, options: { replace?: boolean } = {}) => {
    setParams((current) => {
      const next = serializeFilterParams(current, filters, filterKeys);
      next.set(QueryParams.Page, '1');
      return next;
    }, options);
    setSelected(new Set());
  };

  // A refresh or browser navigation can shrink the result set, so reset page if it does not exist
  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(filteredRules.length / perPage));
    if (data && page > lastPage) {
      setPage(lastPage, { replace: true });
    }
  }, [data, filteredRules.length, page, perPage, setPage]);

  if (isLoading && !data) {
    return <LoadingBox />;
  }

  if ((rulesQuery.isError || alertsQuery.isError) && !data) {
    return <AccessDenied message={error?.message ?? ''} />;
  }

  return (
    <PageWithSidepanel
      isOpen={Boolean(selectedRule)}
      onClose={closeRuleDetails}
      title={t('Alert rule details')}
      panel={selectedRule ? <RuleDetailsPanel rule={selectedRule} /> : null}
    >
      <PageSection hasBodyWrapper={false} isFilled>
        {rulesQuery.isError && (
          <Alert isInline variant="warning" title={t('Alert rules could not be refreshed')}>
            {rulesQuery.error?.message}
          </Alert>
        )}
        {alertsQuery.isError && (
          <Alert isInline variant="warning" title={t('Alerts could not be refreshed')}>
            {alertsQuery.error?.message}
          </Alert>
        )}
        {silencesQuery.isError && (
          <Alert isInline variant="warning" title={t('Silences could not be loaded')} />
        )}
        <PageWithFilters
          filtersId={filtersId}
          filters={
            filtersOpen && (
              <RulesFilterPanel
                rules={managedRules}
                filters={filters}
                onChange={setFilters}
                onClose={() => setFiltersOpen(false)}
              />
            )
          }
        >
          <Panel variant="bordered">
            <PanelHeader>
              <Title headingLevel="h2" size="lg">
                {t('Alert rules')}
              </Title>
            </PanelHeader>
            <Divider />
            <PanelMain>
              <PanelMainBody style={{ paddingBlock: 'var(--pf-t--global--spacer--sm)' }}>
                <Flex alignItems={{ default: 'alignItemsCenter' }}>
                  <Button
                    variant="control"
                    icon={<RhUiFilterFillIcon />}
                    aria-expanded={filtersOpen}
                    aria-controls={filtersId}
                    aria-label={t('Open rule filters')}
                    onClick={() => setFiltersOpen((open) => !open)}
                  >
                    {t('Filters')}
                  </Button>
                  <FlexItem grow={{ default: 'grow' }}>
                    <SearchInput
                      aria-label={t('Search by rule name')}
                      placeholder={t('Search by rule name')}
                      resetButtonLabel={t('Reset')}
                      value={filters.name}
                      onChange={(_event, name) =>
                        setFilters({ ...filters, name }, { replace: true })
                      }
                      onClear={() => setFilters({ ...filters, name: '' }, { replace: true })}
                    />
                  </FlexItem>
                  <FlexItem>
                    <RuleActionsDropdown
                      selectedRuleIds={selected}
                      filteredRules={filteredRules}
                      onRulesDisabled={(ids) =>
                        setSelected((current) => new Set([...current].filter((id) => !ids.has(id))))
                      }
                    />
                  </FlexItem>
                  <FlexItem>
                    <Button
                      variant="primary"
                      component={CreateAlertRuleLink}
                      data-test={DataTestIDs.CreateAlertRuleButton}
                    >
                      {t('Create a new alert rule')}
                    </Button>
                  </FlexItem>
                </Flex>
                <SelectedFilters<RuleFilters, RuleFilterKey>
                  filters={filters}
                  defaults={defaultRuleFilters}
                  labels={ruleFilterLabels}
                  onChange={setFilters}
                  formatLabelText={(key, value) => {
                    if (key === 'labels' || key === 'namespace' || key === 'component') {
                      return value;
                    }
                    if (key === 'managedBy') {
                      return ruleLabel(value, t);
                    }
                    if (key === 'source' || key === 'severity') {
                      return t(startCase(value));
                    }
                    return t(value);
                  }}
                  getLabelStatus={(key, value) =>
                    key === 'severity' ? getSeverityColors(value).labelStatus : undefined
                  }
                />
              </PanelMainBody>
            </PanelMain>
            <Divider />
            <PanelMain>
              <PanelMainBody style={{ paddingBlock: 'var(--pf-t--global--spacer--sm)' }}>
                <TablePagination
                  itemCount={filteredRules.length}
                  {...pagination}
                  variant="top"
                  isCompact
                  rightActions={<ManageColumnsButton onClick={() => setColumnsOpen(true)} />}
                />
                <Divider style={{ marginBlockStart: 'var(--pf-t--global--spacer--sm)' }} />
                <InnerScrollContainer
                  tabIndex={0}
                  role="region"
                  aria-label={t('Alert rules table scroll area')}
                >
                  <RulesTable
                    rules={pageRules}
                    columns={columns}
                    sort={sort}
                    onSort={(column, direction) => setSort({ column, direction })}
                    selected={selected}
                    onSelect={(ids, checked) => {
                      setSelected((current) => {
                        const next = new Set(current);
                        ids.forEach((id) => {
                          if (checked) {
                            next.add(id);
                          } else {
                            next.delete(id);
                          }
                        });
                        return next;
                      });
                    }}
                  />
                </InnerScrollContainer>
                {filteredRules.length > 0 && (
                  <TablePagination
                    itemCount={filteredRules.length}
                    {...pagination}
                    variant="bottom"
                  />
                )}
              </PanelMainBody>
            </PanelMain>
          </Panel>
        </PageWithFilters>
        {columnsOpen && (
          <TableColumnsModal
            isOpen
            definitions={ruleColumns}
            columns={columns}
            defaults={defaultRuleColumns}
            required={requiredRuleColumns}
            onClose={() => setColumnsOpen(false)}
            onSave={(columns) => {
              setParams((current) => {
                const next = new URLSearchParams(current);
                next.set(QueryParams.Columns, JSON.stringify(columns));
                if (!columns.includes(column)) {
                  next.delete(QueryParams.Sort);
                  next.delete(QueryParams.SortDirection);
                }
                return next;
              });
              setColumnsOpen(false);
            }}
          />
        )}
      </PageSection>
    </PageWithSidepanel>
  );
}
