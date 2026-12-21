import { SilenceStates } from '@openshift-console/dynamic-plugin-sdk';
import type { Silence } from '@openshift-console/dynamic-plugin-sdk';
import { isEqual } from 'lodash-es';

import type {
  GetAlertsResponse,
  GetRulesResponse,
} from '@/shared/clients/alert-management-api/generated/api';
import { createAlertsResponse } from '@/shared/test-utils/alert/fixtures/alerts';
import { createRulesResponse } from '@/shared/test-utils/alert/fixtures/rules';
import { createSilences } from '@/shared/test-utils/alert/fixtures/silences';
import { fixtureTimeMs } from '@/shared/test-utils/fixture-time';

type SilenceInput = Pick<
  Silence,
  'id' | 'matchers' | 'startsAt' | 'endsAt' | 'comment' | 'createdBy'
>;

function silenceState(silence: SilenceInput, nowMs: number) {
  if (Date.parse(silence.startsAt) > nowMs) {
    return SilenceStates.Pending;
  }
  return Date.parse(silence.endsAt) <= nowMs ? SilenceStates.Expired : SilenceStates.Active;
}

function matches(matchers: Silence['matchers'], labels: Record<string, string>) {
  return matchers.every(({ name, value, isRegex, isEqual }) => {
    const actual = labels[name] ?? '';
    const matched = isRegex ? new RegExp(`^(?:${value})$`).test(actual) : actual === value;
    return isEqual === false ? !matched : matched;
  });
}

/** Isolated snapshots of the management reads and Alertmanager silence writes used by the UI. */
export function createMockAlertManagementBackend({
  rules = createRulesResponse(),
  alerts = createAlertsResponse(rules),
  silences = createSilences(),
  now = () => fixtureTimeMs,
}: {
  rules?: GetRulesResponse;
  alerts?: GetAlertsResponse;
  silences?: Silence[];
  now?: () => number;
} = {}) {
  const ruleStore = structuredClone(rules);
  const alertStore = structuredClone(alerts);
  const silenceStore = structuredClone(silences);
  let nextId = 1;

  function findSilence(id: string) {
    const silence = silenceStore.find((s) => s.id === id);
    if (!silence) {
      throw new Error(`Silence not found: ${id}`);
    }
    return silence;
  }

  // DELETE ends the silence; it remains in GET /api/v2/silences until garbage collection.
  function expireSilence(id: string) {
    const silence = findSilence(id);
    const nowMs = now();
    const state = silenceState(silence, nowMs);
    if (state !== SilenceStates.Expired) {
      silence.endsAt = new Date(nowMs).toISOString();
      silence.updatedAt = silence.endsAt;
      if (state === SilenceStates.Pending) {
        silence.startsAt = silence.endsAt;
      }
    }
  }

  // POST /api/v2/silences returns the assigned ID, including a new ID on replacement/recreation.
  function saveSilence(input: SilenceInput) {
    const nowMs = now();
    const updatedAt = new Date(nowMs).toISOString();
    const startsAtMs = Date.parse(input.startsAt);
    const endsAtMs = Date.parse(input.endsAt);
    if (!Number.isFinite(startsAtMs) || !Number.isFinite(endsAtMs) || endsAtMs < startsAtMs) {
      throw new Error('Invalid silence time range');
    }
    // Missing labels evaluate to '', so this also rejects an empty matcher list.
    if (matches(input.matchers, {})) {
      throw new Error('At least one matcher must not match the empty string');
    }
    const previous = input.id ? findSilence(input.id) : undefined;
    if (previous) {
      const state = silenceState(previous, nowMs);
      const sameStart =
        Math.floor(Date.parse(previous.startsAt) / 1000) === Math.floor(startsAtMs / 1000);
      if (
        isEqual(previous.matchers, input.matchers) &&
        ((state === SilenceStates.Pending && startsAtMs >= nowMs) ||
          (state === SilenceStates.Active && sameStart && endsAtMs >= nowMs))
      ) {
        Object.assign(previous, structuredClone(input), { updatedAt });
        return { silenceID: previous.id };
      }
      expireSilence(previous.id);
    }
    let id: string;
    do {
      id = `test-silence-${nextId++}`;
    } while (silenceStore.some((s) => s.id === id));
    silenceStore.push({
      ...structuredClone(input),
      id,
      startsAt: new Date(Math.max(startsAtMs, nowMs)).toISOString(),
      updatedAt,
      firingAlerts: [],
    });
    return { silenceID: id };
  }

  function getSilences(): Silence[] {
    const nowMs = now();
    return structuredClone(silenceStore).map((s) => ({
      ...s,
      status: { state: silenceState(s, nowMs) },
    }));
  }

  function getAlertsResponse(): GetAlertsResponse {
    const nowMs = now();
    const active = silenceStore.filter((s) => silenceState(s, nowMs) === SilenceStates.Active);
    const response = structuredClone(alertStore);
    for (const alert of response.data.alerts) {
      if (
        alert.state === 'firing' &&
        alert.labels.openshift_io_alert_backend === 'alertmanager' &&
        active.some((s) => matches(s.matchers, alert.labels))
      ) {
        alert.state = 'silenced';
      }
    }
    return response;
  }

  return {
    getRulesResponse: () => structuredClone(ruleStore),
    getAlertsResponse,
    getSilences,
    saveSilence,
    expireSilence,
  };
}
