import type {
  AccessReviewResourceAttributes,
  PrometheusLabels,
} from '@openshift-console/dynamic-plugin-sdk';
import type { DropdownItemProps } from '@patternfly/react-core';
import { useHref } from 'react-router';

import { AlertActionItem } from '@/features/alert-management-api/components/table/action-items/AlertActionItem';
import { useSilenceAlertNavigation } from '@/features/alert-management-api/hooks/useSilenceAlertNavigation';
import { getCreateSilenceUrl } from '@/features/alert-management-api/utils/urls';
import { useMonitoring } from '@/shared/hooks/useMonitoring';

const clusterAccessReview: AccessReviewResourceAttributes = {
  group: 'monitoring.coreos.com',
  resource: 'alertmanagers',
  subresource: 'api',
  verb: 'create',
  name: 'main',
  namespace: 'openshift-monitoring',
};

type SilenceActionItemProps = Pick<DropdownItemProps, 'children' | 'description'> & {
  labels: PrometheusLabels;
  requireNamespace?: boolean;
  'data-test'?: string;
};

export function SilenceActionItem({
  labels,
  requireNamespace = false,
  ...props
}: SilenceActionItemProps) {
  const { useAlertsTenancy, accessCheckLoading } = useMonitoring();
  const { navigateToSilence } = useSilenceAlertNavigation();
  const href = useHref(getCreateSilenceUrl(labels));
  const { namespace } = labels;

  if (requireNamespace && useAlertsTenancy && !namespace) {
    return <AlertActionItem {...props} isDisabled />;
  }

  return (
    <AlertActionItem
      {...props}
      accessReview={
        useAlertsTenancy && namespace
          ? {
              group: 'monitoring.coreos.com',
              resource: 'prometheusrules',
              verb: 'create',
              namespace,
            }
          : clusterAccessReview
      }
      isDisabled={accessCheckLoading}
      to={href}
      onClick={(event) => {
        if (
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey ||
          event.button !== 0
        ) {
          return;
        }
        event.preventDefault();
        navigateToSilence(labels);
      }}
    />
  );
}
