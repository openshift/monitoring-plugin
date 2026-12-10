import { DependencyList, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router';

import { filtersFromQuery, queryFromFilters } from '@/features/logging/components/AttributeFilters';
import { AttributeList, Filters } from '@/features/logging/components/filters/filter-types';
import {
  ResourceLabel,
  ResourceToStreamLabels,
} from '@/features/logging/components/ParseResources';
import { useLogsConfig } from '@/features/logging/hooks/LogsConfigProvider';
import { useTimeRange } from '@/features/logging/hooks/useTimeRange';
import { getBrowserTimezone } from '@/features/logging/utils/date-utils';
import {
  Config,
  Direction,
  Schema,
  SchemaConfig,
  TimeRange,
} from '@/features/logging/utils/logs-types';
import { intervalFromTimeRange } from '@/features/logging/utils/time-range';
import { getSchema } from '@/features/logging/utils/value-utils';
import { QueryParams } from '@/shared/constants/query-params';

interface UseURLStateHook {
  defaultTenant?: string;
  getDefaultQuery?({ tenant, schema }: { tenant: string; schema: Schema }): string;
  getAttributes?: ({
    tenant,
    config,
    schema,
    t,
  }: {
    tenant: string;
    config: Config;
    schema: Schema;
    t: (key: string) => string;
  }) => AttributeList | undefined;
  attributesDependencies?: DependencyList;
}

const STORED_TIMEZONE_KEY = 'logging-view-plugin/timezone';

export const DEFAULT_TENANT = 'application';
const DEFAULT_SHOW_RESOURCES = '0';
const DEFAULT_SHOW_STATS = '0';

export const defaultQueryFromTenant = ({
  tenant = DEFAULT_TENANT,
  schema,
}: {
  tenant?: string;
  schema: Schema;
}) => {
  const logType = ResourceToStreamLabels[ResourceLabel.LogType];
  return `{ ${schema === Schema.otel ? logType.otel : logType.viaq}="${tenant}" }${schema === Schema.viaq ? ' | json' : ''}`;
};

const getDirectionValue = (value?: string | null): Direction =>
  value !== null ? (value === 'forward' ? 'forward' : 'backward') : 'backward';

export const useURLState = ({
  defaultTenant = DEFAULT_TENANT,
  getDefaultQuery,
  getAttributes,
  attributesDependencies,
}: UseURLStateHook) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [queryParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { config, configLoaded } = useLogsConfig();

  const initialTenant = queryParams.get(QueryParams.Tenant) ?? defaultTenant;
  const initialSchema: Schema = getSchema(queryParams.get(QueryParams.Schema) ?? config?.schema);

  const initialQuery =
    queryParams.get(QueryParams.Q) ??
    getDefaultQuery?.({ tenant: initialTenant, schema: initialSchema }) ??
    defaultQueryFromTenant({ tenant: initialTenant, schema: initialSchema });

  const initialTimeRangeStart = queryParams.get(QueryParams.Start);
  const initialTimeRangeEnd = queryParams.get(QueryParams.End);
  const initialDirection = queryParams.get(QueryParams.Direction);
  const initialResorcesShown =
    (queryParams.get(QueryParams.ShowResources) ?? DEFAULT_SHOW_RESOURCES) === '1';

  const intitalStatsShown = (queryParams.get(QueryParams.ShowStats) ?? DEFAULT_SHOW_STATS) === '1';

  // Timezone: URL param takes precedence over localStorage,
  // which takes precedence over browser default
  const getStoredTimezone = (): string | null => {
    try {
      const stored = window.localStorage.getItem(STORED_TIMEZONE_KEY);
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  };
  const initialTimezone =
    queryParams.get(QueryParams.Timezone) ?? getStoredTimezone() ?? getBrowserTimezone();

  const [query, setQuery] = useState(initialQuery);
  const [tenant, setTenant] = useState(initialTenant);
  const [schema, setSchema] = useState(initialSchema);
  const attributes = useMemo<AttributeList>(
    () => (getAttributes ? (getAttributes({ tenant, config, schema, t }) ?? []) : []),
    [tenant, config, schema, ...(attributesDependencies || [])], // eslint-disable-line
  );
  const [filters, setFilters] = useState<Filters | undefined>(
    filtersFromQuery({ query: initialQuery, attributes, schema }),
  );

  const [areResourcesShown, setAreResourcesShown] = useState<boolean>(initialResorcesShown);
  const [areStatsShown, setAreStatsShown] = useState<boolean>(intitalStatsShown);
  const [direction, setDirection] = useState<Direction>(getDirectionValue(initialDirection));
  const [timezone, setTimezone] = useState<string>(initialTimezone);
  const [urlTimeRange, setUrlTimeRange] = useState<TimeRange | undefined>(
    initialTimeRangeStart && initialTimeRangeEnd
      ? {
          start: initialTimeRangeStart,
          end: initialTimeRangeEnd,
        }
      : undefined,
  );
  const timeRange = useTimeRange({ urlTimeRange });

  const setQueryInURL = (newQuery: string, replace?: boolean) => {
    const trimmedQuery = newQuery.trim();
    const newQueryParams = new URLSearchParams(queryParams);
    newQueryParams.set(QueryParams.Q, trimmedQuery);
    navigate(
      `${location.pathname}?${newQueryParams.toString()}`,
      replace ? { replace: true } : undefined,
    );
  };

  const setTenantInURL = (selectedTenant: string) => {
    const newQueryParams = new URLSearchParams(queryParams);
    newQueryParams.set(QueryParams.Q, ''); // reset query when changing tenant
    newQueryParams.set(QueryParams.Tenant, selectedTenant);
    navigate(`${location.pathname}?${newQueryParams.toString()}`);
  };

  const setSchemaInURL = (selectedSchema: Schema) => {
    const newQueryParams = new URLSearchParams(queryParams);
    if (selectedSchema) {
      newQueryParams.set(QueryParams.Schema, selectedSchema as string);

      // re create query based on current filters and new schema
      const newQuery = queryFromFilters({
        existingQuery: '',
        filters,
        attributes,
        tenant,
        schema: selectedSchema,
      });
      newQueryParams.set(QueryParams.Q, newQuery);

      navigate(`${location.pathname}?${newQueryParams.toString()}`);
    } else {
      newQueryParams.delete(QueryParams.Schema);
      navigate(`${location.pathname}?${newQueryParams.toString()}`);
    }
  };

  const setShowResourcesInURL = (showResources: boolean) => {
    const newQueryParams = new URLSearchParams(queryParams);
    newQueryParams.set(QueryParams.ShowResources, showResources ? '1' : '0');
    navigate(`${location.pathname}?${newQueryParams.toString()}`);
  };

  const setShowStatsInURL = (showStats: boolean) => {
    const newQueryParams = new URLSearchParams(queryParams);
    newQueryParams.set(QueryParams.ShowStats, showStats ? '1' : '0');
    navigate(`${location.pathname}?${newQueryParams.toString()}`);
  };

  const setTimeRangeInURL = (selectedTimeRange: TimeRange) => {
    const newQueryParams = new URLSearchParams(queryParams);
    newQueryParams.set(QueryParams.Start, String(selectedTimeRange.start));
    newQueryParams.set(QueryParams.End, String(selectedTimeRange.end));
    navigate(`${location.pathname}?${newQueryParams.toString()}`);
  };

  const setDirectionInURL = (selectedDirection?: 'forward' | 'backward') => {
    const newQueryParams = new URLSearchParams(queryParams);
    if (selectedDirection) {
      newQueryParams.set(QueryParams.Direction, selectedDirection);
    } else {
      newQueryParams.delete(QueryParams.Direction);
    }
    navigate(`${location.pathname}?${newQueryParams.toString()}`);
  };

  const setTimezoneInURL = (selectedTimezone: string) => {
    const newQueryParams = new URLSearchParams(queryParams);
    newQueryParams.set(QueryParams.Timezone, selectedTimezone);
    navigate(`${location.pathname}?${newQueryParams.toString()}`);
    // Also persist to localStorage
    try {
      window.localStorage.setItem(STORED_TIMEZONE_KEY, JSON.stringify(selectedTimezone));
    } catch {
      // Ignore localStorage errors
    }
  };

  useEffect(() => {
    if (config?.schema != SchemaConfig.select) {
      const queryFromParams = queryParams.get(QueryParams.Q);

      const queryInNewSchema =
        getDefaultQuery?.({ tenant: initialTenant, schema: initialSchema }) ??
        defaultQueryFromTenant({ tenant: initialTenant, schema: initialSchema });

      if (!queryFromParams) {
        setQueryInURL(queryInNewSchema, true);
      } else {
        // only replace the current query if its the default query
        const defaultOtelQuery =
          getDefaultQuery?.({ tenant: initialTenant, schema: Schema.otel }) ??
          defaultQueryFromTenant({ tenant: initialTenant, schema: Schema.otel });

        const defaultViaqQuery =
          getDefaultQuery?.({ tenant: initialTenant, schema: Schema.viaq }) ??
          defaultQueryFromTenant({ tenant: initialTenant, schema: Schema.viaq });

        if (queryFromParams == defaultOtelQuery || queryFromParams == defaultViaqQuery) {
          setQueryInURL(queryInNewSchema, true);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSchema, schema, configLoaded]);

  useEffect(() => {
    const schemaValue = getSchema(queryParams.get(QueryParams.Schema) ?? config?.schema);
    const queryValue = queryParams.get(QueryParams.Q) ?? initialQuery;
    const tenantValue = queryParams.get(QueryParams.Tenant) ?? DEFAULT_TENANT;
    const showResourcesValue = queryParams.get(QueryParams.ShowResources) ?? DEFAULT_SHOW_RESOURCES;
    const showStatsValue = queryParams.get(QueryParams.ShowStats) ?? DEFAULT_SHOW_STATS;
    const timeRangeStartValue = queryParams.get(QueryParams.Start);
    const timeRangeEndValue = queryParams.get(QueryParams.End);
    const directionValue = queryParams.get(QueryParams.Direction);
    const timezoneValue =
      queryParams.get(QueryParams.Timezone) ?? getStoredTimezone() ?? getBrowserTimezone();

    setQuery(queryValue.trim());
    setTenant(tenantValue);
    setSchema(schemaValue);
    setDirection(getDirectionValue(directionValue));
    setTimezone(timezoneValue);
    setAreResourcesShown(showResourcesValue === '1');
    setAreStatsShown(showStatsValue === '1');
    setFilters(
      filtersFromQuery({ query: queryValue, attributes: attributes, schema: schemaValue }),
    );
    setUrlTimeRange((prevTimeRange) => {
      if (!timeRangeStartValue || !timeRangeEndValue) {
        return undefined;
      }

      if (
        prevTimeRange?.start === timeRangeStartValue &&
        prevTimeRange?.end === timeRangeEndValue
      ) {
        return prevTimeRange;
      }

      return {
        start: timeRangeStartValue,
        end: timeRangeEndValue,
      };
    });
  }, [queryParams, attributes, config?.schema, initialQuery]);

  return {
    initialQuery,
    query,
    setQueryInURL,
    tenant,
    setTenantInURL,
    schema,
    setSchemaInURL,
    areResourcesShown,
    setShowResourcesInURL,
    areStatsShown,
    setShowStatsInURL,
    filters,
    setFilters,
    timeRange,
    setTimeRangeInURL,
    setDirectionInURL,
    timezone,
    setTimezoneInURL,
    attributes,
    direction,
    interval: intervalFromTimeRange(timeRange),
  };
};
