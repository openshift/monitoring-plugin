import { Box } from '@mui/material';
import { DashboardResource, EphemeralDashboardResource } from '@perses-dev/client';
import {
  ChartsProvider,
  ErrorAlert,
  ErrorBoundary,
  getResourceExtendedDisplayName,
  useChartsTheme,
} from '@perses-dev/components';
import {
  Dashboard,
  DashboardDiscardChangesConfirmationDialog,
  DeletePanelDialog,
  DeletePanelGroupDialog,
  EditJsonDialog,
  EmptyDashboardProps,
  LeaveDialog,
  PanelDrawer,
  PanelGroupDialog,
  SaveChangesConfirmationDialog,
  useDashboard,
  useDiscardChangesConfirmationDialog,
  useEditMode,
} from '@perses-dev/dashboards';
import { useDatasourceStore } from '@perses-dev/plugin-system';
import { ReactElement, ReactNode, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { useToast } from '@/features/perses-dashboards/components/ToastProvider';
import { OCPDashboardToolbar } from '@/features/perses-dashboards/pages/dashboard-page/DashboardToolbar';
import { ExternalPanelAddition } from '@/features/perses-dashboards/pages/dashboard-page/ExternalPanelAddition';
import { useUpdateDashboardMutation } from '@/features/perses-dashboards/utils/dashboard-api';
import { QueryParams } from '@/shared/constants/query-params';

export interface DashboardAppProps {
  dashboardResource: DashboardResource | EphemeralDashboardResource;
  emptyDashboardProps?: Partial<EmptyDashboardProps>;
  isReadonly: boolean;
  isVariableEnabled: boolean;
  isDatasourceEnabled: boolean;
  isCreating?: boolean;
  isInitialVariableSticky?: boolean;
  // If true, browser confirmation dialog will be shown
  // when navigating away with unsaved changes (closing tab, ...).
  isLeavingConfirmDialogEnabled?: boolean;
  dashboardTitleComponent?: ReactNode;
  onDiscard?: (entity: DashboardResource) => void;
}

export const OCPDashboardApp = (props: DashboardAppProps): ReactElement => {
  const {
    dashboardResource,
    emptyDashboardProps,
    isReadonly,
    isVariableEnabled,
    isDatasourceEnabled,
    isCreating,
    isInitialVariableSticky,
    isLeavingConfirmDialogEnabled,
    onDiscard,
  } = props;

  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  const chartsTheme = useChartsTheme();
  const { addAlert } = useToast();

  const { isEditMode, setEditMode } = useEditMode();
  const { dashboard, setDashboard } = useDashboard();

  const [originalDashboard, setOriginalDashboard] = useState<
    DashboardResource | EphemeralDashboardResource | undefined
  >(undefined);
  const [saveErrorOccurred, setSaveErrorOccurred] = useState(false);

  useEffect(() => {
    if (saveErrorOccurred && !isEditMode) {
      setEditMode(true);
      setSaveErrorOccurred(false);
    }
  }, [isEditMode, saveErrorOccurred, setEditMode]);
  const { setSavedDatasources } = useDatasourceStore();

  const { openDiscardChangesConfirmationDialog, closeDiscardChangesConfirmationDialog } =
    useDiscardChangesConfirmationDialog();

  const [searchParams] = useSearchParams();
  const isEdit = searchParams.get(QueryParams.Edit);
  useEffect(() => {
    if (isEdit === 'true') {
      setEditMode(true);
    }
  }, [isEdit, setEditMode]);

  const handleDiscardChanges = (): void => {
    // Reset to the original spec and exit edit mode
    if (originalDashboard) {
      setDashboard(originalDashboard);
    }
    setEditMode(false);
    closeDiscardChangesConfirmationDialog();
    if (onDiscard) {
      onDiscard(dashboard as DashboardResource);
    }
  };

  const onEditButtonClick = (): void => {
    setEditMode(true);
    setOriginalDashboard(dashboard as DashboardResource);
    setSavedDatasources(dashboard.spec.datasources ?? {});
  };

  const onCancelButtonClick = (): void => {
    // check if dashboard has been modified
    if (JSON.stringify(dashboard) === JSON.stringify(originalDashboard)) {
      setEditMode(false);
    } else {
      openDiscardChangesConfirmationDialog({
        onDiscardChanges: () => {
          handleDiscardChanges();
        },
        onCancel: () => {
          closeDiscardChangesConfirmationDialog();
        },
      });
    }
  };

  const updateDashboardMutation = useUpdateDashboardMutation();

  const onSave = useCallback(
    async (data: DashboardResource | EphemeralDashboardResource) => {
      if (data.kind !== 'Dashboard') {
        throw new Error('Invalid kind');
      }

      try {
        const result = await updateDashboardMutation.mutateAsync(data, {
          onSuccess: (updatedDashboard: DashboardResource) => {
            addAlert(
              t(
                `Dashboard ${getResourceExtendedDisplayName(
                  updatedDashboard,
                )} has been successfully updated`,
              ),
              'success',
            );

            setSaveErrorOccurred(false);
            return updatedDashboard;
          },
        });
        return result;
      } catch (error) {
        addAlert(`${error}`, 'danger');
        setSaveErrorOccurred(true);
        return null;
      }
    },
    [updateDashboardMutation, addAlert, t],
  );

  return (
    <Box
      sx={{
        flexGrow: 1,
        overflowX: 'hidden',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <ExternalPanelAddition isEditMode={isEditMode} onEditButtonClick={onEditButtonClick} />
      <OCPDashboardToolbar
        dashboardName={dashboardResource.metadata.name}
        initialVariableIsSticky={isInitialVariableSticky}
        onSave={onSave}
        isReadonly={isReadonly}
        isVariableEnabled={isVariableEnabled}
        isDatasourceEnabled={isDatasourceEnabled}
        onEditButtonClick={onEditButtonClick}
        onCancelButtonClick={onCancelButtonClick}
      />
      <Box sx={{ paddingTop: 2, paddingX: 2, height: '100%' }}>
        <ErrorBoundary FallbackComponent={ErrorAlert}>
          <Dashboard
            emptyDashboardProps={{
              onEditButtonClick,
              ...emptyDashboardProps,
            }}
          />
        </ErrorBoundary>
        <ChartsProvider chartsTheme={chartsTheme} enablePinning={false} enableSyncGrouping={false}>
          <PanelDrawer />
        </ChartsProvider>
        <PanelGroupDialog />
        <DeletePanelGroupDialog />
        <DeletePanelDialog />
        <DashboardDiscardChangesConfirmationDialog />
        <EditJsonDialog isReadonly={!isEditMode} disableMetadataEdition={!isCreating} />
        <SaveChangesConfirmationDialog />
        {isLeavingConfirmDialogEnabled &&
          isEditMode &&
          (LeaveDialog({ original: originalDashboard, current: dashboard }) as ReactElement)}
      </Box>
    </Box>
  );
};
