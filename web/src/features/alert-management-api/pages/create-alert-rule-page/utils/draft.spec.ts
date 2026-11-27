import {
  defaultFiringPeriod,
  initialDraft,
  STEP_IDS,
  STEP_TITLES,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';

describe('initialDraft', () => {
  it('starts on platform placement with automatic classification', () => {
    const draft = initialDraft();

    expect(draft.placement).toEqual({ kind: 'platform' });
    expect(draft.layer).toEqual({ mode: 'automatic' });
    expect(draft.component).toEqual({ mode: 'automatic' });
  });

  it('fires immediately', () => {
    expect(initialDraft().firing).toEqual({ mode: 'immediately' });
  });

  it('starts with every text field empty, including the required ones', () => {
    const draft = initialDraft();

    expect(draft.alertName).toBe('');
    expect(draft.expression).toBe('');
    expect(draft.severity).toBe('');
    expect(draft.labelsText).toBe('');
    expect(draft.labelInput).toBe('');
    expect(draft.annotations).toEqual({ summary: '', description: '', runbookUrl: null });
  });
});

describe('defaultFiringPeriod', () => {
  it('presets the 5 Minutes the mockup shows', () => {
    expect(defaultFiringPeriod()).toEqual({ mode: 'after', amount: '5', unit: 'm' });
  });
});

describe('STEP_IDS', () => {
  it('follows the prototype steps, minus the deferred fleet-targeting step', () => {
    expect(STEP_IDS).toEqual(['details', 'metadata', 'review']);
  });

  it('titles every step for the left-hand nav', () => {
    expect(STEP_IDS.map((step) => STEP_TITLES[step])).toEqual([
      'Alert rules details',
      'Metadata and notifications',
      'Review and create',
    ]);
  });
});
