import { RedExclamationCircleIcon } from '@openshift-console/dynamic-plugin-sdk';
import { Content, Flex, FlexItem, Icon, Spinner, Tooltip } from '@patternfly/react-core';
import {
  RhUiCheckCircleFillIcon,
  RhUiErrorFillIcon,
  RhUiInformationFillIcon,
  RhUiWarningFillIcon,
} from '@patternfly/react-icons';
import { type ComponentProps, type FC, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { DataTestIDs } from '@/shared/constants/data-test';

export type SummaryStatProps = {
  count: string | number;
  title: string;
  status?: ComponentProps<typeof Icon>['status'];
  footer?: ReactNode;
  statId: string;
  loading?: boolean;
  error?: string;
};

const getIconForStatus = (status: ComponentProps<typeof Icon>['status']) => {
  switch (status) {
    case 'success':
      return <RhUiCheckCircleFillIcon />;
    case 'danger':
      return <RhUiErrorFillIcon />;
    case 'warning':
      return <RhUiWarningFillIcon />;
    case 'info':
      return <RhUiInformationFillIcon />;
    default:
      return null;
  }
};

const SummaryStat: FC<SummaryStatProps> = ({
  count,
  title,
  status,
  footer,
  statId,
  loading,
  error,
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const icon = getIconForStatus(status);

  const renderValue = () => {
    if (loading) {
      return (
        <div data-test={`${DataTestIDs.OverviewPage.SummaryStatLoading}-${statId}`}>
          <Spinner size="md" aria-label={t('Loading {{title}}', { title })} />
        </div>
      );
    }
    if (error) {
      return (
        <Tooltip content={error}>
          <Icon
            status="danger"
            size="md"
            data-test={`${DataTestIDs.OverviewPage.SummaryStatError}-${statId}`}
          >
            <RedExclamationCircleIcon />
          </Icon>
        </Tooltip>
      );
    }
    return (
      <Flex
        spaceItems={{ default: 'spaceItemsXs' }}
        flexWrap={{ default: 'nowrap' }}
        alignItems={{ default: 'alignItemsCenter' }}
      >
        {icon ? (
          <FlexItem>
            <Icon status={status}>{icon}</Icon>
          </FlexItem>
        ) : null}
        <FlexItem
          className="pf-v6-u-font-size-xl pf-v6-u-font-weight-bold"
          data-test={`${DataTestIDs.OverviewPage.SummaryStatCount}-${statId}`}
        >
          {count}
        </FlexItem>
      </Flex>
    );
  };

  const showFooter = footer && !loading && !error;

  return (
    <Flex
      direction={{ default: 'column' }}
      spaceItems={{ default: 'spaceItemsNone' }}
      data-test={`${DataTestIDs.OverviewPage.SummaryStat}-${statId}`}
    >
      <FlexItem>
        <Flex
          spaceItems={{ default: 'spaceItemsMd' }}
          flexWrap={{ default: 'nowrap' }}
          alignItems={{ default: 'alignItemsCenter' }}
        >
          <FlexItem>
            <Content className="pf-v6-u-text-color-subtle">{title}</Content>
          </FlexItem>
          <FlexItem>{renderValue()}</FlexItem>
        </Flex>
      </FlexItem>
      {showFooter ? (
        <FlexItem>
          <Content component="small" className="pf-v6-u-text-color-subtle">
            {footer}
          </Content>
        </FlexItem>
      ) : null}
    </Flex>
  );
};

export default SummaryStat;
