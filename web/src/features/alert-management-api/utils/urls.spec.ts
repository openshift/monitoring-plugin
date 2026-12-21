import { toManagedAlert } from '@/features/alert-management-api/utils/alerts';
import {
  getAlertDetails,
  getAlertDetailsSearch,
  getAlertRuleDetailsSearch,
  getAlertRuleDetailsUrl,
  getCreateSilenceUrl,
  getEditSilenceUrl,
  getSilencesPageUrl,
  SILENCES_PATH,
} from '@/features/alert-management-api/utils/urls';
import { findFirstSdkAlert } from '@/shared/test-utils/alert/fixtures/alerts';
import { computeAlertFingerprint } from '@/shared/utils/alerts/alert-fingerprint';

const alert = toManagedAlert(findFirstSdkAlert('HighRequestLatency'));

it('builds blank silence create links', () => {
  expect(getCreateSilenceUrl()).toBe(`${SILENCES_PATH}/~new`);
  expect(getCreateSilenceUrl({})).toBe(`${SILENCES_PATH}/~new`);
});

it.each([
  { silenceID: 'silence-1', encodedID: 'silence-1' },
  { silenceID: 'silence/with spaces?&=#', encodedID: 'silence%2Fwith%20spaces%3F%26%3D%23' },
  { silenceID: '', encodedID: '' },
])('builds a silence edit link with an encoded ID: $silenceID', ({ silenceID, encodedID }) => {
  expect(
    getEditSilenceUrl(silenceID),
    'Silence edit links should encode the ID as a single path segment',
  ).toBe(`${SILENCES_PATH}/${encodedID}/edit`);
});

it('carries the saved silence ID on the v2 silences page', () => {
  const silenceID = 'id / ? # &';
  const url = new URL(getSilencesPageUrl(silenceID), 'https://console.example.com');
  expect(url.pathname).toBe(SILENCES_PATH);
  expect(url.searchParams.get('silenceID')).toBe(silenceID);
});

it('links directly to a v2 alert using its rule ID and label fingerprint', () => {
  const id = 'rule/with spaces?&=#';
  const url = new URL(
    getAlertDetails({ ...alert, rule: { ...alert.rule, id } }),
    'https://console.example.com',
  );
  expect(url.pathname, 'The link should open the v2 alerts page').toBe('/monitoring/v2/alerts');
  expect([...url.searchParams], 'The link should identify only the selected alert').toEqual([
    ['alertRuleID', id],
    ['alertID', computeAlertFingerprint(alert.labels)],
  ]);
});

it('preserves table state and replaces the selected alert', () => {
  const params = new URLSearchParams(
    getAlertDetailsSearch(
      '?name=Test&aggregate=0&alertRuleID=old&alertID=old',
      alert.rule.id,
      alert.labels,
    ),
  );
  expect(params.get('name')).toBe('Test');
  expect(params.get('aggregate')).toBe('0');
  expect(params.getAll('alertRuleID')).toEqual([alert.rule.id]);
  expect(params.getAll('alertID')).toEqual([computeAlertFingerprint(alert.labels)]);
});

it('preserves rule table state but removes alert selection when selecting a rule', () => {
  const params = new URLSearchParams(
    getAlertRuleDetailsSearch('?name=Test&alertRuleID=old&alertID=old', alert.rule),
  );
  expect(params.get('name')).toBe('Test');
  expect(params.getAll('alertRuleID')).toEqual([alert.rule.id]);
  expect(params.has('alertID')).toBe(false);
});

it('links to the new alert rules table with an encoded rule ID', () => {
  const id = 'rule/with spaces?&=#';
  const url = new URL(getAlertRuleDetailsUrl({ id }), 'https://console.example.com');
  expect(url.pathname).toBe('/monitoring/v2/management/alertrules');
  expect([...url.searchParams]).toEqual([['alertRuleID', id]]);
});
