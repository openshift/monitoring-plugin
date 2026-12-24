import '@/features/perses-dashboards/utils/perses-config';
import '@/features/perses-dashboards/assets/perses-patternfly-tokens.css';
import { ThemeOptions, ThemeProvider } from '@mui/material';
import { ChartThemeColor, getThemeColors } from '@patternfly/react-charts/victory';
import {
  chart_color_blue_100,
  chart_color_blue_300,
  chart_color_blue_400,
  chart_color_blue_500,
  t_color_gray_10,
  t_color_gray_90,
  t_color_gray_95,
  t_color_white,
  t_global_background_color_100,
  t_global_background_color_400,
} from '@patternfly/react-tokens';
import { DashboardResource, FetchProvider, Kind } from '@perses-dev/client';
import {
  ChartsProvider,
  generateChartsTheme,
  getTheme,
  PersesChartsTheme,
  SnackbarProvider,
  typography,
} from '@perses-dev/components';
import { ComponentsProvider } from '@perses-dev/components/next';
import { defaultIcons } from '@perses-dev/components/next/primitives/defaults';
import {
  DashboardProvider,
  DatasourceStoreProvider,
  PanelFocusProvider,
  VariableProviderWithQueryParams,
} from '@perses-dev/dashboards';
import {
  DataQueriesProvider,
  PluginLoader,
  PluginRegistry,
  remotePluginLoader,
  RouterProvider,
  TimeRangeProviderWithQueryParams,
  useInitialRefreshInterval,
  useInitialTimeRange,
  usePluginBuiltinVariableDefinitions,
  ValidationProvider,
} from '@perses-dev/plugin-system';
import {
  BuiltinVariableDefinition,
  DurationString,
  QueryDefinition,
  UnknownSpec,
} from '@perses-dev/spec';
import { ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { StringParam, useQueryParam } from 'use-query-params';

import { patternFlyComponents } from '@/features/perses-dashboards/components/adapters';
import { consoleFetchFn } from '@/features/perses-dashboards/utils/console-fetch-fn';
import { OcpDatasourceApi } from '@/features/perses-dashboards/utils/datasource-api';
import { CachedDatasourceAPI } from '@/features/perses-dashboards/utils/perses/datasource-cache-api';
import {
  PERSES_PROXY_BASE_PATH,
  useFetchPersesDashboard,
} from '@/features/perses-dashboards/utils/perses-client';
import { LoadingBox } from '@/shared/console/console-shared/src/components/loading/LoadingBox';
import { QueryParams } from '@/shared/constants/query-params';
import { useFeatures } from '@/shared/hooks/useFeatures';
import { usePatternFlyTheme } from '@/shared/hooks/usePatternflyTheme';

// Override eChart defaults with PatternFly colors.
const patternflyBlue100 = chart_color_blue_100.value;
const patternflyBlue300 = chart_color_blue_300.value;
const patternflyBlue400 = chart_color_blue_400.value;
const patternflyBlue500 = chart_color_blue_500.value;
const patternflyBlue600 = chart_color_blue_100.value;
const defaultPaletteColors = [patternflyBlue400, patternflyBlue500, patternflyBlue600];

const chartColorScale = getThemeColors(ChartThemeColor.multiUnordered).chart.colorScale;
const patternflyChartsMultiUnorderedPalette = Array.isArray(chartColorScale)
  ? chartColorScale.flatMap((cssColor) => {
      // colors stored as 'var(--pf-chart-theme--multi-color-unordered--ColorScale--3400, #73c5c5)'
      // need to extract the hex value, because fillStyle() of <canvas> does not support CSS vars
      const match = cssColor.match(/#[a-fA-F0-9]+/);
      return match ? [match[0]] : [];
    })
  : [];

interface PersesWrapperProps {
  children?: ReactNode;
  project: string;
}

const mapPatterflyThemeToMUI = (theme: 'light' | 'dark'): ThemeOptions => {
  const isDark = theme === 'dark';
  const primaryTextColor = isDark ? t_color_white.value : t_color_gray_95.value;
  const primaryBackgroundColor = isDark
    ? t_global_background_color_400.value
    : t_global_background_color_100.value;

  return {
    typography: {
      ...typography,
      fontFamily: 'var(--pf-t--global--font--family--body)',
      subtitle1: {
        // Card Heading
        fontFamily: 'var(--pf-t--global--font--family--heading)',
        fontWeight: 'var(--pf-t--global--font--weight--heading--default)',
        lineHeight: 'var(--pf-v6-c-card__title-text--LineHeight)',
        fontSize: 'var(--pf-t--global--font--size--heading--sm)',
      },
      h2: {
        // Panel Group Heading
        fontWeight: 'var(--pf-t--global--font--weight--body--default)',
        fontSize: 'var(--pf-t--global--font--size--600)',
      },
    },
    palette: {
      mode: isDark ? 'dark' : 'light', // Help CodeMirror detect theme mode
      primary: {
        light: chart_color_blue_100.value,
        main: patternflyBlue300,
        dark: patternflyBlue500,
        contrastText: t_color_white.value,
      },
      secondary: {
        main: primaryTextColor,
        light: primaryTextColor,
        dark: primaryTextColor,
      },
      background: {
        default: primaryBackgroundColor,
        paper: primaryBackgroundColor,
        navigation: primaryBackgroundColor,
        code: primaryBackgroundColor,
        tooltip: primaryBackgroundColor,
        lighter: primaryBackgroundColor,
        border: primaryBackgroundColor,
      },
      text: {
        primary: primaryTextColor,
        secondary: primaryTextColor,
        disabled: primaryTextColor,
        navigation: primaryTextColor,
        accent: primaryTextColor,
        link: primaryTextColor,
        linkHover: primaryTextColor,
      },
    },
    components: {
      MuiTypography: {
        styleOverrides: {
          root: {
            // Custom Time Range Selector
            '&.MuiClock-meridiemText': {
              color: primaryTextColor,
            },
          },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: {
            borderRadius: 'var(--pf-t--global--border--radius--medium)',
            borderColor: 'var(--pf-t--global--border--color--default)',
            backgroundColor: 'var(--pf-t--global--background--color--primary--default)',
          },
        },
      },
      MuiCardHeader: {
        styleOverrides: {
          root: {
            '&.MuiCardHeader-root': {
              borderBottom: 'none',
              paddingBlockEnd: 'var(--pf-t--global--spacer--md)',
              paddingBlockStart: 'var(--pf-t--global--spacer--md)',
              paddingLeft: 'var(--pf-t--global--spacer--md)',
              paddingRight: 'var(--pf-t--global--spacer--md)',
            },
          },
        },
      },
      MuiCardContent: {
        styleOverrides: {
          root: {
            '&.MuiCardContent-root': {
              borderTop: 'none',
              '&:last-child': {
                paddingBottom: 'var(--pf-t--global--spacer--md)',
                paddingLeft: 'var(--pf-t--global--spacer--sm)',
                paddingRight: 'var(--pf-t--global--spacer--md)',
              },
            },
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          notchedOutline: {
            borderColor: 'var(--pf-t--global--border--color--control--default)',
          },
          root: {
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: 'var(--pf-t--global--border--color--clicked)',
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: 'var(--pf-t--global--border--color--clicked)',
            },
            backgroundColor: 'var(--pf-t--global--background--color--control--default)',
          },
          input: {
            // Dashboard Variables >> Text Variable
            padding: '8.5px 14px',
          },
        },
      },
      MuiSelect: {
        styleOverrides: {
          icon: {
            color: primaryTextColor,
          },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            '&.MuiButton-colorPrimary': {
              borderRadius: 'var(--pf-t--global--border--radius--pill)',
              borderColor: 'var(--pf-t--global--border--color--default)',
              color: isDark ? patternflyBlue100 : patternflyBlue300,
            },
            // Buttons with colored backgrounds should have white text
            '&.MuiButton-contained.MuiButton-colorPrimary': {
              color: t_color_white.value,
            },
          },
          outlinedSecondary: {
            borderColor: 'var(--pf-t--global--border--color--default)',
            borderRadius: 'var(--pf-t--global--border--radius--pill)',
            color: isDark ? patternflyBlue100 : patternflyBlue300,
          },
        },
      },
      MuiButtonGroup: {
        styleOverrides: {
          root: {
            // Remove border-radius from button groups to prevent pill shape
            '& .MuiButton-root': {
              borderRadius: 'var(--pf-t--global--border--radius--tiny) !important',
            },
          },
          grouped: {
            borderRadius: 'var(--pf-t--global--border--radius--tiny)  !important',
          },
          firstButton: {
            borderRadius: 'var(--pf-t--global--border--radius--tiny)  !important',
          },
          lastButton: {
            borderRadius: 'var(--pf-t--global--border--radius--tiny)  !important',
          },
          middleButton: {
            borderRadius: 'var(--pf-t--global--border--radius--tiny)  !important',
          },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            // Align placeholder text in Editing Panel
            '&.MuiFormLabel-root.MuiInputLabel-root.MuiInputLabel-formControl.MuiInputLabel-animated.MuiInputLabel-sizeMedium.MuiInputLabel-outlined.MuiFormLabel-colorPrimary[data-shrink="false"]':
              {
                top: '-7px',
              },
          },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: {
            // Selected tab color
            '&.MuiButtonBase-root.MuiTab-root.Mui-selected': {
              color: isDark ? patternflyBlue100 : patternflyBlue300,
            },
          },
        },
      },
      MuiTabs: {
        styleOverrides: {
          indicator: {
            // Tab indicator should match color of selected MuiTab
            '&.MuiTabs-indicator': {
              backgroundColor: isDark ? patternflyBlue100 : patternflyBlue300,
            },
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            // Editing Variables Panel
            '&.MuiDrawer-paper.MuiDrawer-paperAnchorRight': {
              borderTopLeftRadius: 'var(--pf-t--global--border--radius--medium) !important',
              borderBottomLeftRadius: 'var(--pf-t--global--border--radius--medium) !important',
              borderTopRightRadius: '0 !important',
              borderBottomRightRadius: '0 !important',
            },
            '&.MuiDrawer-paper.MuiDrawer-paperAnchorLeft': {
              borderTopRightRadius: 'var(--pf-t--global--border--radius--medium) !important',
              borderBottomRightRadius: 'var(--pf-t--global--border--radius--medium) !important',
              borderTopLeftRadius: '0 !important',
              borderBottomLeftRadius: '0 !important',
            },
            // Editing Variable Panel - drawer cancel button
            '& .MuiButton-colorSecondary': {
              borderRadius: 'var(--pf-t--global--border--radius--pill) !important',
            },
            backgroundColor: 'var(--pf-t--global--background--color--floating--default)',
            backgroundImage: 'none',
          },
        },
      },
      MuiAccordion: {
        styleOverrides: {
          root: {
            // Editing Variables Panel
            borderRadius: 'var(--pf-t--global--border--radius--medium) !important',
            '&.MuiAccordion-root': {
              borderRadius: 'var(--pf-t--global--border--radius--medium) !important',
            },
            // Hide the separator line above accordion
            '&::before': {
              opacity: '0 !important',
            },
            backgroundColor:
              'var(--pf-t--global--background--color--action--plain--default) !important',
          },
        },
      },
      MuiAccordionSummary: {
        styleOverrides: {
          root: {
            // Editing Variables Panel - accordion header
            borderRadius: 'var(--pf-t--global--border--radius--medium) !important',
            backgroundColor: 'var(--pf-t--global--background--color--floating--default) !important',
            '&.Mui-expanded': {
              borderBottomLeftRadius: '0 !important',
              borderBottomRightRadius: '0 !important',
              borderTopLeftRadius: 'var(--pf-t--global--border--radius--medium) !important',
              borderTopRightRadius: 'var(--pf-t--global--border--radius--medium) !important',
            },
          },
        },
      },
      MuiAccordionDetails: {
        styleOverrides: {
          root: {
            // Editing Variables Panel - accordion contents
            backgroundColor: 'var(--pf-t--global--background--color--floating--default) !important',
            borderBottomLeftRadius: 'var(--pf-t--global--border--radius--medium) !important',
            borderBottomRightRadius: 'var(--pf-t--global--border--radius--medium) !important',
            borderTopLeftRadius: '0 !important',
            borderTopRightRadius: '0 !important',
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            // Uniform font weight in all table cells
            fontWeight: 'var(--pf-t--global--font--weight--body--default) !important',
          },
        },
      },
      MuiAppBar: {
        styleOverrides: {
          root: {
            backgroundColor: 'transparent !important',
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            backgroundColor: 'var(--pf-t--global--background--color--floating--default)',
            backgroundImage: 'none',
          },
        },
      },
    },
  };
};

export function useRemotePluginLoader(): PluginLoader {
  const pluginLoader = useMemo(
    () =>
      remotePluginLoader({
        baseURL: window.PERSES_PLUGIN_ASSETS_PATH,
        apiPrefix: window.PERSES_PLUGIN_ASSETS_PATH,
      }),
    [],
  );

  return pluginLoader;
}

export function PersesWrapper({ children, project }: PersesWrapperProps) {
  const { theme } = usePatternFlyTheme();
  const navigate = useNavigate();
  const isDark = theme === 'dark';
  const { features } = useFeatures();
  const uiCustomizationEnabled =
    features['monitoring-console-plugin']?.['perses-ui-customization'] ?? false;

  const muiTheme = getTheme(theme, {
    shape: {
      borderRadius: 6,
    },
    ...mapPatterflyThemeToMUI(theme),
  });

  const chartsTheme: PersesChartsTheme = generateChartsTheme(muiTheme, {
    echartsTheme: {
      color: patternflyChartsMultiUnorderedPalette,
      tooltip: {
        backgroundColor: isDark ? t_color_gray_10.value : t_global_background_color_400.value,
        borderColor: isDark ? t_color_gray_10.value : t_global_background_color_400.value,
        textStyle: {
          color: isDark ? t_color_gray_90.value : t_color_white.value,
        },
      },
    },
    thresholds: {
      defaultColor: patternflyBlue300,
      palette: defaultPaletteColors,
    },
  });

  const pluginLoader = useRemotePluginLoader();

  const content = (
    <ThemeProvider theme={muiTheme}>
      <FetchProvider fetchFn={consoleFetchFn}>
        <RouterProvider RouterComponent={Link} navigate={navigate}>
          <ChartsProvider chartsTheme={chartsTheme}>
            <SnackbarProvider
              anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
              variant="default"
            >
              <PluginRegistry pluginLoader={pluginLoader}>
                {!project ? (
                  <>{children}</>
                ) : (
                  <InnerWrapper project={project}>{children}</InnerWrapper>
                )}
              </PluginRegistry>
            </SnackbarProvider>
          </ChartsProvider>
        </RouterProvider>
      </FetchProvider>
    </ThemeProvider>
  );

  // TODO: use the Perses ThemeProvider here instead of a plain div once it's available
  return uiCustomizationEnabled ? (
    <div data-perses-mode={theme}>
      <ComponentsProvider components={patternFlyComponents} icons={defaultIcons}>
        {content}
      </ComponentsProvider>
    </div>
  ) : (
    content
  );
}

interface InnerWrapperProps {
  children?: ReactNode;
  project: string;
}

function InnerWrapper({ children, project }: InnerWrapperProps) {
  const [dashboardName] = useQueryParam(QueryParams.Dashboard, StringParam);
  const { data } = usePluginBuiltinVariableDefinitions();
  const { persesDashboard, persesDashboardLoading } = useFetchPersesDashboard(
    project,
    dashboardName,
  );
  const DEFAULT_DASHBOARD_DURATION = '30m';
  const DEFAULT_REFRESH_INTERVAL = '0s';

  const dashboardDuration = persesDashboard?.spec?.duration;
  const dashboardTimeInterval = persesDashboard?.spec?.refreshInterval;

  const effectiveDuration = dashboardDuration || DEFAULT_DASHBOARD_DURATION;
  const effectiveRefreshInterval = dashboardTimeInterval || DEFAULT_REFRESH_INTERVAL;

  const initialTimeRange = useInitialTimeRange(effectiveDuration);
  const initialRefreshInterval = useInitialRefreshInterval(effectiveRefreshInterval);

  const builtinVariables = useMemo(() => {
    const result = [
      {
        kind: 'BuiltinVariable',
        spec: {
          name: '__dashboard',
          value: () => dashboardName,
          source: 'Dashboard',
          display: {
            name: '__dashboard',
            description: 'The name of the current dashboard',
            hidden: true,
          },
        },
      } as BuiltinVariableDefinition,
      {
        kind: 'BuiltinVariable',
        spec: {
          name: '__project',
          value: () => project,
          source: 'Dashboard',
          display: {
            name: '__project',
            description: 'The name of the current dashboard project',
            hidden: true,
          },
        },
      } as BuiltinVariableDefinition,
    ];
    if (data) {
      data.forEach((def: BuiltinVariableDefinition) => result.push(def));
    }
    return result;
  }, [data, project, dashboardName]);

  if (persesDashboardLoading) {
    return <LoadingBox />;
  }

  return (
    <TimeRangeProviderWithQueryParams
      initialTimeRange={initialTimeRange}
      initialRefreshInterval={initialRefreshInterval}
    >
      <VariableProviderWithQueryParams
        builtinVariableDefinitions={builtinVariables}
        initialVariableDefinitions={persesDashboard?.spec?.variables}
        key={persesDashboard?.metadata.name}
      >
        <PersesPrometheusDatasourceWrapper queries={[]} dashboardResource={persesDashboard}>
          {persesDashboard ? (
            <DashboardProvider
              initialState={{
                dashboardResource: persesDashboard,
              }}
            >
              <ValidationProvider>{children}</ValidationProvider>
            </DashboardProvider>
          ) : (
            <>{children}</>
          )}
        </PersesPrometheusDatasourceWrapper>
      </VariableProviderWithQueryParams>
    </TimeRangeProviderWithQueryParams>
  );
}

interface PersesPrometheusDatasourceWrapperProps {
  queries: Array<QueryDefinition<Kind, UnknownSpec>>;
  dashboardResource?: DashboardResource;
  duration?: DurationString;
  children?: ReactNode;
}

export function PersesPrometheusDatasourceWrapper({
  queries,
  children,
  dashboardResource,
}: PersesPrometheusDatasourceWrapperProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const datasourceApi = useMemo(() => {
    return new CachedDatasourceAPI(new OcpDatasourceApi(t, PERSES_PROXY_BASE_PATH));
  }, [t]);

  return (
    <PanelFocusProvider>
      <DatasourceStoreProvider dashboardResource={dashboardResource} datasourceApi={datasourceApi}>
        <DataQueriesProvider definitions={queries}>{children}</DataQueriesProvider>
      </DatasourceStoreProvider>
    </PanelFocusProvider>
  );
}
