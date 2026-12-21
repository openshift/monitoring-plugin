import type { HttpError } from '@openshift-console/dynamic-plugin-sdk';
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
  Tooltip,
} from '@patternfly/react-core';
import { RhUiFilterFillIcon } from '@patternfly/react-icons';
import { InnerScrollContainer } from '@patternfly/react-table';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';

import { SilenceActions } from '@/features/alert-management-api/components/details/SilenceActions';
import { SelectedFilters } from '@/features/alert-management-api/components/filters/SelectedFilters';
import { PageWithFilters } from '@/features/alert-management-api/components/layout/PageWithFilters';
import { PageWithSidepanel } from '@/features/alert-management-api/components/layout/PageWithSidepanel';
import { ManageColumnsButton } from '@/features/alert-management-api/components/table/ManageColumnsButton';
import { TableColumnsModal } from '@/features/alert-management-api/components/table/TableColumnsModal';
import { useAlertManagementData } from '@/features/alert-management-api/hooks/useAlertManagementData';
import { useAlertManagementSort } from '@/features/alert-management-api/hooks/useAlertManagementSort';
// The silences page hosts the silence-details panel rather than a separate route.
// eslint-disable-next-line import/no-restricted-paths
import { SilenceDetailsPanel } from '@/features/alert-management-api/pages/silence-details/SilenceDetailsPanel';
import { SilencesFilterPanel } from '@/features/alert-management-api/pages/silences-page/components/SilencesFilterPanel';
import { SilencesTable } from '@/features/alert-management-api/pages/silences-page/components/SilencesTable';
import { useSilenceDetailsSidebar } from '@/features/alert-management-api/pages/silences-page/hooks/useSilenceDetailsSidebar';
import {
  defaultSilenceColumns,
  defaultSilenceFilters,
  defaultSilenceSort,
  emptySilenceFilters,
  fallbackSilenceSort,
  filterSilences,
  parseSilenceColumns,
  requiredSilenceColumns,
  silenceColumns,
  SilenceFilterKey,
  silenceFilterKeys,
  silenceFilterLabels,
  SilenceFilters,
  silenceStateLabel,
  silenceStates,
  sortSilences,
} from '@/features/alert-management-api/pages/silences-page/utils/silences';
import {
  parseFilterParams,
  serializeFilterParams,
} from '@/features/alert-management-api/utils/filter-params';
import { toManagedSilence } from '@/features/alert-management-api/utils/silences';
import { getCreateSilenceUrl } from '@/features/alert-management-api/utils/urls';
import { useTablePagination } from '@/shared/components/table/hooks/useTablePagination';
import { TablePagination } from '@/shared/components/table/TablePagination';
import { AccessDenied } from '@/shared/console/console-shared/src/components/empty-state/AccessDenied';
import { LoadingBox } from '@/shared/console/console-shared/src/components/loading/LoadingBox';
import { QueryParams } from '@/shared/constants/query-params';

const filtersId = 'silence-filters';

export function SilencesManagementPage() {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { data, rulesQuery, alertsQuery, silencesQuery } = useAlertManagementData();
  const [params, setParams] = useSearchParams();
  const silences = useMemo(
    () => data?.silences ?? silencesQuery.data?.map(toManagedSilence),
    [data?.silences, silencesQuery.data],
  );

  const { selectedSilence, closeSilenceDetails } = useSilenceDetailsSidebar(
    silences,
    !!silencesQuery.data && !silencesQuery.isFetching && !silencesQuery.isError,
  );

  const [columnsOpen, setColumnsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const pagination = useTablePagination({ perPage: 20 });
  const { page, perPage, setPage } = pagination;

  const filters = useMemo<SilenceFilters>(() => {
    const parsed = parseFilterParams(params, defaultSilenceFilters, silenceFilterKeys);
    return {
      ...parsed,
      state: params.has(QueryParams.State)
        ? parsed.state.filter((value) =>
            silenceStates.includes(value as (typeof silenceStates)[number]),
          )
        : defaultSilenceFilters.state,
      scope: parsed.scope.filter((value) => value === 'Cluster' || value === 'Namespace'),
    };
  }, [params]);

  const columns = parseSilenceColumns(params.get(QueryParams.Columns));

  const defaultSort = columns.includes(defaultSilenceSort.column)
    ? defaultSilenceSort
    : fallbackSilenceSort;
  const { sort, setSort } = useAlertManagementSort(columns, defaultSort);
  const { column, direction } = sort;

  const filteredSilences = useMemo(
    () => sortSilences(filterSilences(silences ?? [], filters), { column, direction }),
    [silences, filters, column, direction],
  );

  const pageSilences = filteredSilences.slice((page - 1) * perPage, page * perPage);
  const filterScope = JSON.stringify(filters);
  const [selection, setSelection] = useState(() => ({
    scope: filterScope,
    ids: new Set<string>(),
  }));

  // Preserve selections by ID across fetch refreshes and clear them on filter changes.
  if (selection.scope !== filterScope) {
    setSelection({ scope: filterScope, ids: new Set() });
  } else if (selection.ids.size > 0) {
    const remainingIds = new Set(
      filteredSilences.flatMap(({ id }) => (selection.ids.has(id) ? [id] : [])),
    );
    if (remainingIds.size !== selection.ids.size) {
      setSelection({ ...selection, ids: remainingIds });
    }
  }

  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(filteredSilences.length / perPage));
    if (silences && page > lastPage) {
      setPage(lastPage, { replace: true });
    }
  }, [filteredSilences.length, perPage, page, setPage, silences]);

  const setFilters = (next: SilenceFilters, options: { replace?: boolean } = {}) => {
    setParams((current) => {
      const updated = serializeFilterParams(current, next, silenceFilterKeys);
      // Preserve an explicit all-states choice instead of restoring the default states.
      if (next.state.length === 0) {
        updated.set(QueryParams.State, '');
      }
      updated.set(QueryParams.Page, '1');
      return updated;
    }, options);
  };

  if (silencesQuery.isLoading && !silencesQuery.data) {
    return <LoadingBox />;
  }

  if (silencesQuery.isError && !silencesQuery.data) {
    const error = silencesQuery.error as HttpError | null;
    const status = error?.response?.status ?? error?.code;
    if (status === 401 || status === 403) {
      return <AccessDenied message={error?.message ?? ''} />;
    }
    return (
      <PageSection>
        <Alert isInline variant="danger" title={t('Error loading silences')}>
          {error?.message}
        </Alert>
      </PageSection>
    );
  }

  return (
    <PageWithSidepanel
      isOpen={!!selectedSilence}
      onClose={closeSilenceDetails}
      title={selectedSilence?.name || selectedSilence?.id || t('Silence details')}
      headerActions={selectedSilence && <SilenceActions silence={selectedSilence} />}
      panel={
        selectedSilence && (
          <SilenceDetailsPanel
            silence={selectedSilence}
            alertsLoading={alertsQuery.isLoading || rulesQuery.isLoading}
          />
        )
      }
    >
      <PageSection hasBodyWrapper={false} isFilled>
        {silencesQuery.isError && (
          <Alert isInline variant="warning" title={t('Error loading silences')}>
            {silencesQuery.error?.message}
          </Alert>
        )}
        {(rulesQuery.isError || alertsQuery.isError) && (
          <Alert isInline variant="warning" title={t('Error loading firing alert counts')}>
            {(rulesQuery.error ?? alertsQuery.error)?.message}
          </Alert>
        )}
        <PageWithFilters
          filtersId={filtersId}
          filters={
            filtersOpen && (
              <SilencesFilterPanel
                silences={silences ?? []}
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
                {t('Silences')}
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
                    aria-label={t('Open silence filters')}
                    onClick={() => setFiltersOpen((open) => !open)}
                  >
                    {t('Filters')}
                  </Button>
                  <FlexItem grow={{ default: 'grow' }}>
                    <SearchInput
                      aria-label={t('Search by silence name')}
                      placeholder={t('Search by silence name')}
                      value={filters.name}
                      resetButtonLabel={t('Reset')}
                      onChange={(_, name) => setFilters({ ...filters, name }, { replace: true })}
                      onClear={() => setFilters({ ...filters, name: '' }, { replace: true })}
                    />
                  </FlexItem>
                  <FlexItem>
                    <Button
                      variant="primary"
                      component={(props) => <Link {...props} to={getCreateSilenceUrl()} />}
                    >
                      {t('Create silence')}
                    </Button>
                  </FlexItem>
                </Flex>
                <SelectedFilters<SilenceFilters, SilenceFilterKey>
                  filters={filters}
                  defaults={emptySilenceFilters}
                  labels={silenceFilterLabels}
                  formatLabelText={(key, value) => {
                    if (key === 'state') {
                      return silenceStateLabel(value, t);
                    }
                    return key === 'scope' ? t(value) : value;
                  }}
                  onChange={setFilters}
                />
              </PanelMainBody>
            </PanelMain>
            <Divider />
            <PanelMain>
              <PanelMainBody style={{ paddingBlock: 'var(--pf-t--global--spacer--sm)' }}>
                <TablePagination
                  itemCount={filteredSilences.length}
                  {...pagination}
                  variant="top"
                  isCompact
                  rightActions={
                    <Flex alignItems={{ default: 'alignItemsCenter' }}>
                      {selection.ids.size > 0 && (
                        <FlexItem>
                          <Tooltip content={t('Expiring silences is not available yet')}>
                            <Button variant="secondary" isAriaDisabled>
                              {t('Expire selected silences')} ({selection.ids.size})
                            </Button>
                          </Tooltip>
                        </FlexItem>
                      )}
                      <FlexItem>
                        <ManageColumnsButton onClick={() => setColumnsOpen(true)} />
                      </FlexItem>
                    </Flex>
                  }
                />
                <Divider style={{ marginBlockStart: 'var(--pf-t--global--spacer--sm)' }} />
                <InnerScrollContainer
                  tabIndex={0}
                  role="region"
                  aria-label={t('Silences table scroll area')}
                >
                  <SilencesTable
                    silences={pageSilences}
                    firingAlertCountsAvailable={!!data}
                    columns={columns}
                    sort={sort}
                    onSort={(column, direction) => setSort({ column, direction })}
                    selected={selection.ids}
                    onSelect={(ids, checked) =>
                      setSelection((previous) => {
                        const next = new Set(previous.ids);
                        ids.forEach((id) => {
                          if (checked) {
                            next.add(id);
                          } else {
                            next.delete(id);
                          }
                        });
                        return { ...previous, ids: next };
                      })
                    }
                  />
                </InnerScrollContainer>
                {filteredSilences.length > 0 && (
                  <TablePagination
                    itemCount={filteredSilences.length}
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
            definitions={silenceColumns}
            columns={columns}
            defaults={defaultSilenceColumns}
            required={requiredSilenceColumns}
            onClose={() => setColumnsOpen(false)}
            onSave={(next) => {
              setParams((current) => {
                const updated = new URLSearchParams(current);
                updated.set(QueryParams.Columns, JSON.stringify(next));
                if (!next.includes(column)) {
                  updated.delete(QueryParams.Sort);
                  updated.delete(QueryParams.SortDirection);
                }
                return updated;
              });
              setColumnsOpen(false);
            }}
          />
        )}
      </PageSection>
    </PageWithSidepanel>
  );
}
