import { DocumentTitle } from '@openshift-console/dynamic-plugin-sdk';
import { useResolvedExtensions } from '@openshift-console/dynamic-plugin-sdk';
import {
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Divider,
  PageSection,
  Title,
  Tooltip,
} from '@patternfly/react-core';
import { MagicIcon } from '@patternfly/react-icons';
import { useDataQueries } from '@perses-dev/plugin-system';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router';
import { StringParam, useQueryParam } from 'use-query-params';

import {
  PersesDashboardWrapper,
  PersesTempoDatasourceWrapper,
  PersesTracePanelWrapper,
  PersesWrapper,
} from '@/features/tracing/components/PersesWrapper';
import { TracingApp } from '@/features/tracing/components/TracingApp';
import { isOpenOLSHandlerExtension, OpenOLSHandlerProps } from '@/features/tracing/hooks/ols';
import { TempoInstance, useTempoInstance } from '@/features/tracing/hooks/useTempoInstance';
import { linkToSpan, linkToTrace, spanAttributeLinks } from '@/features/tracing/utils/links';
import { QueryParams } from '@/shared/constants/query-params';

import '@/features/tracing/pages/TraceDetailPage/TraceDetailPage.css';

function TraceDetailPage() {
  return (
    <TracingApp>
      <PersesWrapper>
        <PersesDashboardWrapper>
          <TraceDetailPageBody />
        </PersesDashboardWrapper>
      </PersesWrapper>
    </TracingApp>
  );
}

export default TraceDetailPage;

function TraceDetailPageBody() {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { traceId } = useParams();
  const [tempo] = useTempoInstance();
  const location = useLocation();
  const [selectedSpanId] = useQueryParam(QueryParams.SelectSpan, StringParam);

  return (
    <PersesTempoDatasourceWrapper
      tempo={tempo}
      definitions={[
        {
          kind: 'TraceQuery',
          spec: { plugin: { kind: 'TempoTraceQuery', spec: { query: traceId } } },
        },
      ]}
    >
      <PageSection>
        <Breadcrumb>
          <BreadcrumbItem>
            <Link to={`/observe/traces${location.search}`}>{t('Traces')}</Link>
          </BreadcrumbItem>
          <BreadcrumbItem isActive>{t('Trace details')}</BreadcrumbItem>
        </Breadcrumb>
        <PageTitle />
        <Divider className="pf-v6-u-mt-md" />
      </PageSection>
      <PageSection
        isFilled
        hasBodyWrapper={false}
        className="mui-pf-theme"
        style={{ paddingTop: 0 }}
      >
        <GanttChart traceId={traceId} selectedSpanId={selectedSpanId} />
      </PageSection>
    </PersesTempoDatasourceWrapper>
  );
}

interface GanttChartProps {
  traceId?: string;
  selectedSpanId?: string | null;
}

function GanttChart({ traceId, selectedSpanId }: GanttChartProps) {
  const [tempo] = useTempoInstance();
  const { queryResults } = useDataQueries('TraceQuery');
  const trace = queryResults[0]?.data?.trace;

  const [extensions, resolved] = useResolvedExtensions(isOpenOLSHandlerExtension);
  const useOpenOLS = resolved
    ? (extensions[0]?.properties?.provider as OpenOLSHandlerProps['provider'])
    : undefined;

  return (
    <div className="dt-plugin-perses-panel dt-plugin-gantt-chart">
      <PersesTracePanelWrapper
        panelOptions={{
          showIcons: 'always',
          extra:
            useOpenOLS && traceId && tempo && trace
              ? () => <LightspeedButton useOpenOLS={useOpenOLS} traceId={traceId} tempo={tempo} />
              : undefined,
        }}
        definition={{
          kind: 'Panel',
          spec: {
            display: { name: `Trace ${traceId}` },
            plugin: {
              kind: 'TracingGanttChart',
              spec: {
                visual: {
                  palette: {
                    mode: 'categorical',
                  },
                },
                links: {
                  trace: linkToTrace(),
                  span: linkToSpan(),
                  attributes: spanAttributeLinks,
                },
                selectedSpanId,
              },
            },
          },
        }}
      />
    </div>
  );
}

function PageTitle() {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const traceName = useTraceName();

  return (
    <>
      <DocumentTitle>{`${t('Trace')} ${traceName} · ${t('Tracing')}`}</DocumentTitle>
      <Title headingLevel="h1">{traceName}</Title>
    </>
  );
}

function useTraceName(): string {
  const { traceId } = useParams();
  const { queryResults } = useDataQueries('TraceQuery');
  const trace = queryResults[0]?.data?.trace;

  for (const resourceSpan of trace?.resourceSpans ?? []) {
    for (const scopeSpan of resourceSpan.scopeSpans) {
      for (const span of scopeSpan.spans) {
        if (!span.parentSpanId) {
          // found a root span, look for service name attribute
          for (const attr of resourceSpan.resource?.attributes ?? []) {
            if (attr.key === 'service.name' && 'stringValue' in attr.value) {
              return `${attr.value.stringValue}: ${span.name}`;
            }
          }
        }
      }
    }
  }

  // return traceId if span is not loaded or root span is not found
  return traceId ?? '';
}

interface LightspeedButtonProps {
  useOpenOLS: OpenOLSHandlerProps['provider'];
  traceId: string;
  tempo: TempoInstance;
}

function LightspeedButton({ useOpenOLS, traceId, tempo }: LightspeedButtonProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const openOLS = useOpenOLS();

  const handleTraceAISummaryClick = () => {
    const tenant = tempo.tenant ? `, tenant "${tempo.tenant}"` : '';
    openOLS(
      `Analyze the distributed trace "${traceId}" from the Tempo instance "${tempo.name}" ` +
        `(namespace "${tempo.namespace}"${tenant}) and highlight errors, ` +
        'services that need attention, and performance bottlenecks.',
    );
  };

  return (
    <Tooltip content={t('Ask OpenShift Lightspeed')}>
      <Button
        variant="plain"
        onClick={handleTraceAISummaryClick}
        aria-label={t('Ask OpenShift Lightspeed')}
        icon={<MagicIcon />}
      />
    </Tooltip>
  );
}
