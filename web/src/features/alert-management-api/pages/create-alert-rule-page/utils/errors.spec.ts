import type { TFunction } from 'i18next';

import { mapCreateError } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/errors';

// Marks translated copy so the tests tell it apart from server text.
const t = ((key: string) => `t:${key}`) as TFunction;

describe('mapCreateError', () => {
  it('surfaces the server message for a rejected body', () => {
    expect(mapCreateError(400, { error: 'invalid severity "fatal"' }, t)).toBe(
      'invalid severity "fatal"',
    );
  });

  it('falls back when a 400 carries no message', () => {
    expect(mapCreateError(400, null, t)).toBe('t:The alert rule is not valid.');
    expect(mapCreateError(400, { error: '  ' }, t)).toBe('t:The alert rule is not valid.');
  });

  it('renders its own copy for a permission failure', () => {
    expect(mapCreateError(403, { error: 'insufficient permissions' }, t)).toBe(
      't:You do not have permission to create alert rules.',
    );
  });

  it('surfaces the server message for a conflict, which may be a duplicate name in the group', () => {
    expect(mapCreateError(409, { error: 'alert rule "X" already exists in group "y"' }, t)).toBe(
      'alert rule "X" already exists in group "y"',
    );
  });

  it('falls back for a conflict without a message', () => {
    expect(mapCreateError(409, undefined, t)).toBe(
      't:An alert rule with the same definition already exists.',
    );
  });

  it('surfaces the server message when the target rejects the rule', () => {
    expect(
      mapCreateError(
        405,
        {
          error:
            'cannot add user-defined alert rule to a platform-managed PrometheusRule; create an AlertingRule CR instead',
        },
        t,
      ),
    ).toBe(
      'cannot add user-defined alert rule to a platform-managed PrometheusRule; create an AlertingRule CR instead',
    );
  });

  it('falls back for a 405 without a message', () => {
    expect(mapCreateError(405, null, t)).toBe('t:The rule cannot be added to the selected target.');
    expect(mapCreateError(405, { error: '  ' }, t)).toBe(
      't:The rule cannot be added to the selected target.',
    );
  });

  it('renders a generic message for anything else', () => {
    expect(mapCreateError(500, { error: 'boom' }, t)).toBe(
      't:The alert rule could not be created.',
    );
    expect(mapCreateError(0, 'not json', t)).toBe('t:The alert rule could not be created.');
  });
});
