import { TraceDomain } from '@/features/troubleshooting/korrel8r/trace';
import { Constraint, Query, URIRef } from '@/features/troubleshooting/korrel8r/types';
import { Duration, Unit } from '@/features/troubleshooting/utils/time';
import { fixtureTimeIso, fixtureTimeMs, minutesOffset } from '@/shared/test-utils/fixture-time';

const rangeStartMs = fixtureTimeMs - 2 * Unit.DAY;
const rangeEndMs = fixtureTimeMs - Unit.DAY;

beforeEach(() => vi.setSystemTime(fixtureTimeMs));
afterEach(() => vi.useRealTimers());

const tempo = 'namespace=openshift-tracing&name=platform&tenant=platform';

const roundtrip = [
  {
    url: `observe/traces?${tempo}`,
    query: `trace:span:{}`,
  },
  {
    url: `observe/traces?${tempo}&q=%7Bresource.service.name%3D%22article-service%22%7D`,
    query: `trace:span:{resource.service.name="article-service"}`,
  },
  {
    url: `observe/traces/1599dfd76bc896101a9811857ae3c3c9?${tempo}`,
    query: `trace:span:{trace:id="1599dfd76bc896101a9811857ae3c3c9"}`,
  },
];

describe('TraceDomain.fromURL', () => {
  it.each([
    ...roundtrip,
    {
      url: `observe/traces`,
      query: `trace:span:{}`,
    },
  ])('$url', ({ url, query }) =>
    expect(new TraceDomain().linkToQuery(new URIRef(url))).toEqual(Query.parse(query)),
  );
});

describe('TraceDomain.fromQuery', () => {
  it.each([
    ...roundtrip,
    {
      query: `trace:span:{ }`,
      url: `observe/traces?${tempo}`,
    },
    {
      query: `trace:span:{resource.service.name="shop-backend"}`,
      url: `observe/traces?${tempo}&q=%7Bresource.service.name%3D%22shop-backend%22%7D`,
    },
  ])('$query', ({ query, url }) => {
    expect(new TraceDomain().queryToLink(Query.parse(query)).toString()).toEqual(url);
  });
});

describe('TraceDomain.queryToLink with duration constraint', () => {
  it('uses duration string when end is close to now', () => {
    const domain = new TraceDomain();
    const query = Query.parse('trace:span:{}');
    const constraint = Constraint.fromAPI({
      start: minutesOffset(-15),
      end: fixtureTimeIso,
    });
    const link = domain.queryToLink(query, constraint);
    expect(link.searchParams.get('start')).toEqual('15m');
    expect(link.searchParams.get('end')).toBeFalsy();
  });

  it('uses timestamps when end is not close to now', () => {
    const domain = new TraceDomain();
    const query = Query.parse('trace:span:{}');
    const constraint = Constraint.fromAPI({
      start: new Date(rangeStartMs).toISOString(),
      end: new Date(rangeEndMs).toISOString(),
    });
    const link = domain.queryToLink(query, constraint);
    expect(link.searchParams.get('start')).toEqual(String(rangeStartMs));
    expect(link.searchParams.get('end')).toEqual(String(rangeEndMs));
  });
});

describe('TraceDomain.linkToPeriod', () => {
  it('parses duration string to Duration', () => {
    const domain = new TraceDomain();
    const link = new URIRef('observe/traces?start=15m');
    const period = domain.linkToPeriod(link);
    expect(period).toBeDefined();
    expect(Duration.isDuration(period!)).toBe(true);
    expect((period as Duration).count).toEqual(15);
    expect((period as Duration).unit).toEqual(Unit.MINUTE);
  });

  it('parses timestamps to Range', () => {
    const domain = new TraceDomain();
    const start = new Date(rangeStartMs);
    const end = new Date(rangeEndMs);
    const link = new URIRef(`observe/traces?start=${start.getTime()}&end=${end.getTime()}`);
    const period = domain.linkToPeriod(link);
    expect(period).toBeDefined();
    expect(Duration.isDuration(period!)).toBe(false);
    const [pStart, pEnd] = period!.startEnd();
    expect(pStart).toEqual(start);
    expect(pEnd).toEqual(end);
  });

  it('returns undefined when no start param', () => {
    const domain = new TraceDomain();
    const link = new URIRef('observe/traces?q={}');
    expect(domain.linkToPeriod(link)).toBeUndefined();
  });

  it('defaults end to now when end param is missing', () => {
    const domain = new TraceDomain();
    const start = new Date(rangeStartMs);
    const link = new URIRef(`observe/traces?start=${rangeStartMs}`);
    const period = domain.linkToPeriod(link);
    expect(Duration.isDuration(period!)).toBe(false);
    const [pStart] = period!.startEnd();
    expect(pStart).toEqual(start);
  });

  it('returns undefined for an unparseable start param', () => {
    const domain = new TraceDomain();
    const link = new URIRef('observe/traces?start=not-a-date');
    expect(domain.linkToPeriod(link)).toBeUndefined();
  });

  it('returns undefined for an unparseable end param', () => {
    const domain = new TraceDomain();
    const link = new URIRef(`observe/traces?start=${rangeStartMs}&end=not-a-date`);
    expect(domain.linkToPeriod(link)).toBeUndefined();
  });
});
