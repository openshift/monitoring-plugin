import {
  Class,
  Constraint,
  Domain,
  Query,
  URIRef,
} from '@/features/troubleshooting/korrel8r/types';
import { Duration, parseRange, Period } from '@/features/troubleshooting/utils/time';
import { QueryParams } from '@/shared/constants/query-params';

// URL formats:
// Get all spans in a single trace:
//   observe/traces/<trace-id>
// Search for get selected spans
//   observe/traces/?namespace=<tempoNamespace>&name=<tempoName>&tenant=<tempoTenant>&q=<traceQL>

// TODO hard-coded tempo location, need to make this configurable between console & korrel8r.
// Get from the console page environment (change from using URL as context?)
const [tempoNamespace, tempoName, tempoTenant] = ['openshift-tracing', 'platform', 'platform'];

export class TraceDomain extends Domain {
  constructor() {
    super('trace');
  }

  class(name: string): Class {
    if (name !== 'span') throw this.badClass(name);
    return new Class(this.name, name);
  }

  linkToQuery(link: URIRef): Query {
    const m = link.pathname.match(/observe\/traces(?:\/([0-9a-fA-F]{32})\/?)?$/);
    if (!m) throw this.badLink(link);
    const traceQL = m[1] ? `{trace:id="${m[1]}"}` : link.searchParams.get(QueryParams.Q) || '{}';
    return this.class('span').query(traceQL);
  }

  queryToLink(query: Query, constraint?: Constraint): URIRef {
    this.checkQuery(query);
    const traceQL = query.selector;
    const traceID = traceQL.match(/\{ *trace:id *= *"([0-9a-fA-F]{32})" *\}/)?.[1] || '';
    const period = constraint?.period;
    let timeParams: { [QueryParams.Start]?: string; [QueryParams.End]?: string };
    if (period) {
      if (Duration.isDuration(period)) {
        timeParams = { [QueryParams.Start]: period.toString() };
      } else {
        const [start, end] = period.startEnd();
        timeParams = {
          [QueryParams.Start]: String(start.getTime()),
          [QueryParams.End]: String(end.getTime()),
        };
      }
    }
    return new URIRef(`observe/traces${traceID ? `/${traceID}` : ''}`, {
      [QueryParams.Namespace]: tempoNamespace,
      [QueryParams.Name]: tempoName,
      [QueryParams.Tenant]: tempoTenant,
      [QueryParams.Q]: !traceID && !/^\{\s*\}$/.test(traceQL) && traceQL,
      ...timeParams,
    });
  }

  linkToPeriod(link: URIRef): Period | undefined {
    const startParam = link.searchParams.get(QueryParams.Start);
    if (!startParam) return undefined;
    const duration = Duration.parse(startParam);
    if (duration) return duration;

    return parseRange(startParam, link.searchParams.get(QueryParams.End) || undefined);
  }
}
