/* eslint-disable react-hooks/refs */
import { DashboardResource } from '@perses-dev/client';
import { useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { StringParam, useQueryParam } from 'use-query-params';

import { useActiveProject } from '@/features/perses-dashboards/components/project/useActiveProject';
import { useOcpProjects } from '@/features/perses-dashboards/hooks//useOcpProjects';
import { usePerses } from '@/features/perses-dashboards/hooks/usePerses';
import type { DashboardMetadata } from '@/features/perses-dashboards/types/types';
import { QueryParams } from '@/shared/constants/query-params';
import { useBoolean } from '@/shared/hooks/useBoolean';
import { getDashboardUrl, usePerspective } from '@/shared/hooks/usePerspective';
import { ALL_NAMESPACES_KEY } from '@/shared/utils/utils';

// This hook syncs with multiple external API's, redux, and URL state. Its a lot, but needs to all
// be in a single location
export const useDashboardsData = () => {
  const navigate = useNavigate();
  const { perspective } = usePerspective();
  const { activeProject, setActiveProject } = useActiveProject();
  const { ocpProjectsLoaded } = useOcpProjects();
  const [queryParams] = useSearchParams();

  // track initial page load to prevent a full page loading state when swapping dashboards
  // or projects
  const { value: initialPageLoad, setFalse: setInitialPageLoadFalse } = useBoolean(true);

  // Retrieve perses dashboard information
  const { persesDashboards, persesDashboardsLoading, persesProjectsLoading } = usePerses();
  const [dashboardName] = useQueryParam(QueryParams.Dashboard, StringParam);

  // Determine when to stop having the full page loader be used
  const combinedInitialLoad = useMemo(() => {
    if (!initialPageLoad) {
      return false;
    }
    if (ocpProjectsLoaded && !persesDashboardsLoading && !persesProjectsLoading) {
      setInitialPageLoadFalse();
      return false;
    }
    return true;
  }, [
    ocpProjectsLoaded,
    persesDashboardsLoading,
    initialPageLoad,
    setInitialPageLoadFalse,
    persesProjectsLoading,
  ]);

  const prevDashboardsRef = useRef<DashboardResource[]>([]);
  const prevMetadataRef = useRef<DashboardMetadata[]>([]);

  // Homogenize data needed for dashboards dropdown between legacy and perses dashboards
  // to enable both to use the same component
  const combinedDashboardsMetadata = useMemo<DashboardMetadata[]>(() => {
    if (combinedInitialLoad) {
      return [];
    }

    // Check if dashboards data has actually changed to avoid recreation
    const dashboardsChanged =
      persesDashboards.length !== prevDashboardsRef.current.length ||
      persesDashboards.some((dashboard, i) => {
        const prevDashboard = prevDashboardsRef.current[i];
        return (
          dashboard?.metadata?.name !== prevDashboard?.metadata?.name ||
          dashboard?.spec?.display?.name !== prevDashboard?.spec?.display?.name ||
          dashboard?.metadata?.project !== prevDashboard?.metadata?.project
        );
      });

    if (!dashboardsChanged && prevMetadataRef.current.length > 0) {
      return prevMetadataRef.current;
    }

    const newMetadata = persesDashboards.map((persesDashboard) => {
      const name = persesDashboard?.metadata?.name;
      const displayName = persesDashboard?.spec?.display?.name || name;

      return {
        name,
        project: persesDashboard?.metadata?.project,
        tags: ['perses'],
        title: displayName,
        persesDashboard,
      };
    });

    prevDashboardsRef.current = persesDashboards;
    prevMetadataRef.current = newMetadata;
    return newMetadata;
  }, [persesDashboards, combinedInitialLoad]);

  // Retrieve dashboard metadata for the currently selected project
  const activeProjectDashboardsMetadata = useMemo<DashboardMetadata[]>(() => {
    if (activeProject === ALL_NAMESPACES_KEY) {
      return combinedDashboardsMetadata;
    }
    return combinedDashboardsMetadata.filter((combinedDashboardMetadata) => {
      return combinedDashboardMetadata.project === activeProject;
    });
  }, [combinedDashboardsMetadata, activeProject]);

  const changeBoard = useCallback(
    (newBoard: string) => {
      if (!newBoard) {
        // If the board is being cleared then don't do anything
        return;
      }
      const params = new URLSearchParams(queryParams);

      params.delete(QueryParams.Edit);

      const dashboard = combinedDashboardsMetadata.find((item) => item.name === newBoard);

      const projectToUse =
        activeProject === ALL_NAMESPACES_KEY ? dashboard?.project : activeProject;

      if (projectToUse) {
        params.set(QueryParams.Project, projectToUse);
      }
      params.set(QueryParams.Dashboard, newBoard);
      if (dashboard?.persesDashboard?.spec?.duration) {
        params.set(QueryParams.Start, dashboard.persesDashboard.spec.duration);
      }
      if (dashboard?.persesDashboard?.spec?.refreshInterval) {
        params.set(QueryParams.Refresh, dashboard.persesDashboard.spec.refreshInterval);
      }

      let url = getDashboardUrl(perspective);
      url = `${url}?${params.toString()}`;

      if (newBoard !== dashboardName) {
        navigate(url, { replace: true });
      }
    },
    [perspective, dashboardName, navigate, activeProject, combinedDashboardsMetadata, queryParams],
  );

  return {
    persesDashboards,
    dashboardName,
    changeBoard,
    activeProjectDashboardsMetadata,
    combinedInitialLoad,
    setActiveProject,
    activeProject,
  };
};
