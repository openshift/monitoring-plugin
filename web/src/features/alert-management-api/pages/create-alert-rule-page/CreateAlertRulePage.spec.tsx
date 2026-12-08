/** @vitest-environment jsdom */

import { k8sListItems } from '@openshift-console/dynamic-plugin-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import type { MockInstance } from 'vitest';

import { CreateAlertRulePage } from '@/features/alert-management-api/pages/create-alert-rule-page/CreateAlertRulePage';
import { DataTestIDs } from '@/shared/constants/data-test';

const addToast = vi.hoisted(() => vi.fn());
const mutateAsync = vi.hoisted(() =>
  vi.fn(async (variables: unknown) => ({ id: 'rid_created', variables })),
);

vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  AlertSeverity: { Critical: 'critical', Warning: 'warning', Info: 'info', None: 'none' },
  DocumentTitle: () => null,
  useToast: () => ({ addToast }),
  useActiveNamespace: () => ['#ALL_NS#', vi.fn()],
  k8sListItems: vi.fn(async ({ model }) =>
    model.kind === 'Project'
      ? [{ metadata: { name: 'team-a' } }, { metadata: { name: 'team-b' } }]
      : [
          { metadata: { name: 'team-a-rules', namespace: 'team-a' } },
          { metadata: { name: 'create-new', namespace: 'team-a' } },
        ],
  ),
}));

vi.mock('@/shared/clients/alert-management-api/generated/api', async () => {
  // vi.mock factories are hoisted above static imports, so React is loaded
  // inside the factory rather than from the module scope.
  const React = await import('react');

  return {
    ...(await vi.importActual<Record<string, unknown>>(
      '@/shared/clients/alert-management-api/generated/api',
    )),
    useCreateAlertRule: () => {
      const [isPending, setIsPending] = React.useState(false);
      const run = async (variables: unknown) => {
        setIsPending(true);
        try {
          return await mutateAsync(variables);
        } finally {
          setIsPending(false);
        }
      };
      return { mutateAsync: run, isPending };
    },
  };
});

const goToReview = () => {
  renderPage();
  fillRequiredFields();
  fireEvent.click(nextButton());
  fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
    target: { value: 'Memory is high' },
  });
  fireEvent.click(nextButton());
};

const LocationProbe = () => {
  const { pathname } = useLocation();
  return <output data-test="location">{pathname}</output>;
};

// The user-source target pickers read namespaces and PrometheusRules through
// react-query, so the page needs a client once that branch renders.
let invalidateQueries: MockInstance;

const renderPage = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  invalidateQueries = vi.spyOn(client, 'invalidateQueries');

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/monitoring/v2/management/alertrules/~new']}>
        <CreateAlertRulePage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      Object.entries(values ?? {}).reduce(
        (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
        key,
      ),
  }),
}));

const byTestId = (testId: string): HTMLElement =>
  document.querySelector(`[data-test="${testId}"]`) as HTMLElement;

const sectionTitle = (): string =>
  byTestId(DataTestIDs.CreateAlertRuleWizard.StepTitle).textContent;

// PatternFly owns the wizard's nav and footer buttons; ouiaId is its test-id prop.
const byOuiaId = (ouiaId: string): HTMLButtonElement =>
  document.querySelector(`[data-ouia-component-id="${ouiaId}"]`) as HTMLButtonElement;

const nextButton = (): HTMLButtonElement => byOuiaId(DataTestIDs.CreateAlertRuleWizard.NextButton);

const createButton = (): HTMLButtonElement =>
  byOuiaId(DataTestIDs.CreateAlertRuleWizard.CreateButton);

const navItem = (step: string): HTMLButtonElement =>
  byOuiaId(`${DataTestIDs.CreateAlertRuleWizard.StepNavItem}-${step}`);

const selectSeverity = (severity: string) => {
  fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.SeveritySelect));
  fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${severity}$`, 'i') }));
};

const fillRequiredFields = () => {
  fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.AlertNameInput), {
    target: { value: 'HighMemory' },
  });
  fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ExpressionInput), {
    target: { value: 'node_memory_usage > 0.9' },
  });
  selectSeverity('critical');
};

const selectUserSource = () => {
  fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SourceSelect), {
    target: { value: 'user' },
  });
};

const openRulePicker = async () => {
  const toggle = byTestId(
    DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect,
  ) as HTMLButtonElement;
  await act(async () => fireEvent.click(toggle));
  return toggle;
};

const selectExistingRule = async (name: string) => {
  await openRulePicker();
  await act(async () => fireEvent.click(await screen.findByRole('option', { name })));
};

const openCreateRuleDialog = async () => {
  await openRulePicker();
  await act(async () =>
    fireEvent.click(screen.getByRole('option', { name: 'Create a new PrometheusRule' })),
  );
};

const selectProject = async (project: string) => {
  fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect));
  await act(async () => {
    fireEvent.click(await screen.findByRole('option', { name: project }));
  });
};

const addNewRule = async (name: string, project = 'team-a') => {
  await openCreateRuleDialog();
  fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleNameInput), {
    target: { value: name },
  });
  await selectProject(project);
  fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleAddButton));
};

const forbidden = Object.assign(new Error('forbidden'), { response: { status: 403 } });

describe('CreateAlertRulePage', () => {
  it('opens on the first of the three MVP steps, with Next enabled', () => {
    renderPage();

    expect(sectionTitle()).toBe('Alert rule definition');
    expect(nextButton().disabled).toBe(false);
    expect(byOuiaId(DataTestIDs.CreateAlertRuleWizard.BackButton).disabled).toBe(true);
    expect(navItem('details').textContent).toContain('Alert rules details');
    expect(navItem('metadata').textContent).toContain('Metadata and notifications');
    expect(navItem('review').textContent).toContain('Review and create');
    expect(navItem('targets')).toBeNull();
  });

  it('stays on the details step and shows required errors when Next is clicked too early', async () => {
    renderPage();

    fireEvent.click(nextButton());

    expect(sectionTitle()).toBe('Alert rule definition');
    expect(screen.getByText('Alert name is required')).toBeDefined();
    expect(screen.getByText('Expression is required')).toBeDefined();
    expect(screen.getByText('Severity is required')).toBeDefined();

    const name = byTestId(DataTestIDs.CreateAlertRuleWizard.AlertNameInput);
    const expression = byTestId(DataTestIDs.CreateAlertRuleWizard.ExpressionInput);
    const severity = byTestId(DataTestIDs.CreateAlertRuleWizard.SeveritySelect);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(expression.getAttribute('aria-invalid')).toBe('true');
    expect(severity.getAttribute('aria-invalid')).toBe('true');
    expect(nextButton().disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(name));
  });

  it('marks only the missing required fields invalid after clicking Next on a partially filled details step', () => {
    renderPage();

    const name = byTestId(DataTestIDs.CreateAlertRuleWizard.AlertNameInput);
    const expression = byTestId(DataTestIDs.CreateAlertRuleWizard.ExpressionInput);
    const severity = byTestId(DataTestIDs.CreateAlertRuleWizard.SeveritySelect);
    fireEvent.change(name, { target: { value: 'HighMemory' } });

    expect(expression.getAttribute('aria-invalid')).not.toBe('true');
    expect(severity.getAttribute('aria-invalid')).not.toBe('true');

    fireEvent.click(nextButton());

    expect(sectionTitle()).toBe('Alert rule definition');
    expect(name.getAttribute('aria-invalid')).not.toBe('true');
    expect(expression.getAttribute('aria-invalid')).toBe('true');
    expect(severity.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText('Alert name is required')).toBeNull();
    expect(screen.getByText('Expression is required')).toBeDefined();
    expect(screen.getByText('Severity is required')).toBeDefined();
  });

  it('advances once the details step is valid', () => {
    renderPage();
    fillRequiredFields();

    expect(screen.queryByText('Alert name is required')).toBeNull();
    fireEvent.click(nextButton());

    expect(sectionTitle()).toBe('Metadata and notifications');
  });

  it('advances to the metadata step and keeps values when going back', () => {
    renderPage();
    fillRequiredFields();

    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');

    fireEvent.click(byOuiaId(DataTestIDs.CreateAlertRuleWizard.BackButton));
    expect(sectionTitle()).toBe('Alert rule definition');
    expect(
      (byTestId(DataTestIDs.CreateAlertRuleWizard.AlertNameInput) as HTMLInputElement).value,
    ).toBe('HighMemory');
  });

  it('keeps unreached steps disabled in the left-hand nav', () => {
    renderPage();
    fillRequiredFields();

    expect(navItem('metadata').disabled).toBe(true);

    fireEvent.click(nextButton());
    expect(navItem('details').disabled).toBe(false);
    expect(navItem('review').disabled).toBe(true);
  });

  it('reports the missing summary on the metadata step instead of disabling Next', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(nextButton());

    expect(nextButton().disabled).toBe(false);
    fireEvent.click(nextButton());

    expect(sectionTitle()).toBe('Metadata and notifications');
    expect(screen.getByText('Summary is required')).toBeDefined();
    expect(
      byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput).getAttribute('aria-invalid'),
    ).toBe('true');

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: 'Memory is high' },
    });
    expect(screen.queryByText('Summary is required')).toBeNull();

    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Review and create');
  });

  it('adds a label chip on Enter and removes it again', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(nextButton());

    const input = byTestId(DataTestIDs.CreateAlertRuleWizard.LabelEntryInput);
    fireEvent.change(input, { target: { value: 'team=platform' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByText('team=platform')).toBeDefined();
    expect((input as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Remove label team=platform' }));
    expect(screen.queryByText('team=platform')).toBeNull();
  });

  const openMetadataWithSummary = () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(nextButton());
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: 'Memory is high' },
    });
    return byTestId(DataTestIDs.CreateAlertRuleWizard.LabelEntryInput) as HTMLInputElement;
  };

  it('gives field help a button that keyboard and screen-reader users can reach', () => {
    renderPage();

    expect(screen.getByRole('button', { name: 'More info for Alert name field' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'More info for Expression field' })).toBeDefined();
  });

  it('lists the label chips as one labelled group, on the step and in the review', () => {
    const input = openMetadataWithSummary();
    fireEvent.change(input, { target: { value: 'team=platform env=prod' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const chips = () => within(screen.getByRole('list', { name: 'Labels' }));
    expect(chips().getByText('team=platform')).toBeDefined();
    expect(chips().getByText('env=prod')).toBeDefined();

    fireEvent.click(nextButton());
    expect(chips().getByText('team=platform')).toBeDefined();
  });

  it('marks the label input invalid when an entry is rejected', () => {
    const input = openMetadataWithSummary();

    fireEvent.change(input, { target: { value: 'no-equals' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('create-alert-rule-labels-error');
  });

  it('splits labels separated by spaces or commas into one chip each', () => {
    const input = openMetadataWithSummary();

    fireEvent.change(input, { target: { value: 'team=platform env=prod, tier=1' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByText('team=platform')).toBeDefined();
    expect(screen.getByText('env=prod')).toBeDefined();
    expect(screen.getByText('tier=1')).toBeDefined();
    expect(input.value).toBe('');
  });

  it('adds the labels when the input loses focus', () => {
    const input = openMetadataWithSummary();

    fireEvent.change(input, { target: { value: 'team=platform' } });
    fireEvent.blur(input);

    expect(screen.getByText('team=platform')).toBeDefined();
  });

  it('keeps an invalid label in the input with its error instead of adding a chip', () => {
    const input = openMetadataWithSummary();

    fireEvent.change(input, { target: { value: 'team=platform severity=info' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByText('team=platform')).toBeDefined();
    expect(screen.queryByText('severity=info', { selector: '.pf-v6-c-label__text' })).toBeNull();
    expect(input.value).toBe('severity=info');
    expect(screen.getByText('Set the severity with the Severity field, not a label')).toBeDefined();
    expect(nextButton().disabled).toBe(false);
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');

    // Editing after a failed attempt hides the error until the entry is
    // committed again, but the uncommitted text still blocks Next.
    fireEvent.change(input, { target: { value: 'other-bad' } });
    expect(screen.queryByText('Set the severity with the Severity field, not a label')).toBeNull();
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Review and create');
  });

  it('still explains a rejected label after leaving the step and coming back', () => {
    const input = openMetadataWithSummary();
    fireEvent.change(input, { target: { value: 'team' } });
    fireEvent.blur(input);

    fireEvent.click(byOuiaId(DataTestIDs.CreateAlertRuleWizard.BackButton));
    fireEvent.click(nextButton());

    expect(screen.getByText('Each label must be in key=value format')).toBeDefined();
  });

  it('does not lose a rejected label when focus leaves for the Next button', () => {
    const input = openMetadataWithSummary();

    fireEvent.change(input, { target: { value: 'team' } });
    fireEvent.blur(input);
    fireEvent.click(nextButton());

    expect(sectionTitle()).toBe('Metadata and notifications');
    expect(input.value).toBe('team');
    expect(screen.getByText('Each label must be in key=value format')).toBeDefined();
  });

  it('keeps Create disabled when an earlier step is broken after reaching review', () => {
    goToReview();
    expect(createButton().disabled).toBe(false);

    fireEvent.click(navItem('metadata'));
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: '' },
    });
    fireEvent.click(navItem('review'));

    expect(createButton().disabled).toBe(true);
  });

  it('shows the runbook URL only once the checkbox is on, then requires a valid URL', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(nextButton());
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: 'Memory is high' },
    });

    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.RunbookUrlInput)).toBeNull();

    const toggle = () => fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.RunbookToggle));

    toggle();
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.RunbookUrlInput)).toBeDefined();
    expect(nextButton().disabled).toBe(false);
    expect(screen.getByText('Runbook URL is required')).toBeDefined();
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');

    toggle();
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Review and create');

    fireEvent.click(navItem('metadata'));
    toggle();
    const urlInput = byTestId(DataTestIDs.CreateAlertRuleWizard.RunbookUrlInput);
    fireEvent.change(urlInput, { target: { value: 'not-a-url' } });
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');

    fireEvent.change(urlInput, { target: { value: 'https://example.com/runbook' } });
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Review and create');
  });

  it('offers a free-text value for components outside the built-in list', () => {
    renderPage();
    fillRequiredFields();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect), {
      target: { value: 'custom-component' },
    });
    const valueInput = byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentValueInput);
    expect(valueInput).toBeDefined();

    fireEvent.change(valueInput, { target: { value: '-invalid' } });
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Alert rule definition');

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect), {
      target: { value: 'etcd' },
    });
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentValueInput)).toBeNull();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect), {
      target: { value: 'custom-component' },
    });
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentValueInput), {
      target: { value: 'team-x' },
    });
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');
  });

  it('keeps the custom component editor open while the typed value matches a preset', () => {
    renderPage();
    fillRequiredFields();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect), {
      target: { value: 'custom-component' },
    });
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentValueInput), {
      target: { value: 'Pod' },
    });

    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentValueInput)).not.toBeNull();
    expect(
      (byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect) as HTMLSelectElement).value,
    ).toBe('custom-component');

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect), {
      target: { value: 'etcd' },
    });
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentValueInput)).toBeNull();
  });

  it('keeps a created PrometheusRule target after leaving and returning to the details step', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    await addNewRule('team-a-extra-rules');

    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect).textContent).toContain(
      'team-a-extra-rules (namespace: team-a)',
    );
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');
    fireEvent.click(byOuiaId(DataTestIDs.CreateAlertRuleWizard.BackButton));

    expect(sectionTitle()).toBe('Alert rule definition');
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect).textContent).toContain(
      'team-a-extra-rules',
    );
  });

  it('selects an existing PrometheusRule from the grouped list', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    await selectExistingRule('create-new');

    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect).textContent).toContain(
      'create-new (namespace: team-a)',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(nextButton());
    expect(sectionTitle()).toBe('Metadata and notifications');
  });

  it('requires a valid name and project before the dialog adds the PrometheusRule', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    await openCreateRuleDialog();

    const add = () =>
      byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleAddButton) as HTMLButtonElement;
    const input = byTestId(
      DataTestIDs.CreateAlertRuleWizard.PrometheusRuleNameInput,
    ) as HTMLInputElement;
    expect(input.labels?.[0]?.textContent).toContain('PrometheusRule Name');
    expect(input.required).toBe(true);
    expect(add().disabled, 'Add needs both a name and a project').toBe(true);

    fireEvent.change(input, { target: { value: 'Not_A_Name' } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText('PrometheusRule name must be a valid DNS subdomain name'),
    ).toBeDefined();

    fireEvent.change(input, { target: { value: 'team-a-extra-rules' } });
    expect(input.getAttribute('aria-invalid')).not.toBe('true');

    await selectProject('team-a');

    expect(add().disabled).toBe(false);
    fireEvent.click(add());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('filters the projects in the create dialog', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    await openCreateRuleDialog();

    await act(async () =>
      fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect)),
    );

    const search = await screen.findByRole('textbox', { name: 'Find a project' });
    const toggle = byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect);
    fireEvent.keyDown(toggle, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).not.toBe(search);
    fireEvent.keyDown(toggle, { key: 'Tab' });
    expect(document.activeElement).toBe(search);

    const menu = screen.getByRole('listbox');
    expect(document.getElementById('create-prometheus-rule-focus-trap')?.contains(menu)).toBe(true);
    expect(menu.closest('.pf-v6-c-modal-box__body')).toBeNull();
    expect(screen.getByRole('option', { name: 'team-a' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'team-b' })).toBeDefined();

    fireEvent.change(search, { target: { value: 'TEAM-B' } });
    expect(screen.queryByRole('option', { name: 'team-a' })).toBeNull();
    expect(screen.getByRole('option', { name: 'team-b' })).toBeDefined();
  });

  it('closes the project menu on Escape without closing the dialog', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    await openCreateRuleDialog();

    fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect));
    const search = await screen.findByRole('textbox', { name: 'Find a project' });
    await act(async () => fireEvent.keyDown(search, { key: 'Escape' }));

    expect(
      byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect).getAttribute(
        'aria-expanded',
      ),
    ).toBe('false');
    expect(screen.getByRole('dialog')).toBeDefined();
  });

  it('trims surrounding whitespace from a new PrometheusRule name', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    await addNewRule('  team-a-extra-rules  ');

    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect).textContent).toContain(
      'team-a-extra-rules (namespace: team-a)',
    );
  });

  it('marks only the field that lost focus as invalid', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    await openCreateRuleDialog();

    const name = byTestId(
      DataTestIDs.CreateAlertRuleWizard.PrometheusRuleNameInput,
    ) as HTMLInputElement;
    const project = byTestId(
      DataTestIDs.CreateAlertRuleWizard.PrometheusRuleProjectSelect,
    ) as HTMLButtonElement;

    fireEvent.blur(name);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(project.getAttribute('aria-required')).toBe('true');
    expect(project.getAttribute('aria-invalid')).not.toBe('true');
    expect(screen.queryByText('A project is required')).toBeNull();

    fireEvent.blur(project);
    expect(project.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('A project is required')).toBeDefined();
  });

  it.each(['high memory', 'HighMemory2', 'A'.repeat(50)])(
    'blocks progression for an invalid alert name: %s',
    (alertName) => {
      renderPage();
      fillRequiredFields();
      const input = byTestId(DataTestIDs.CreateAlertRuleWizard.AlertNameInput);

      fireEvent.change(input, { target: { value: alertName } });
      fireEvent.click(nextButton());

      expect(sectionTitle()).toBe('Alert rule definition');
      expect(input.getAttribute('aria-invalid')).toBe('true');
    },
  );

  it('keeps the required alert name error after the field is cleared', () => {
    renderPage();
    const input = byTestId(DataTestIDs.CreateAlertRuleWizard.AlertNameInput) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'HighMemory' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '' } });

    expect(screen.getByText('Alert name is required')).toBeDefined();
    expect(input.getAttribute('required')).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('create-alert-rule-name-error');
    expect(document.getElementById('create-alert-rule-name-error')?.textContent).toContain(
      'Alert name is required',
    );
  });

  it('keeps the required summary error after the field is cleared', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(nextButton());
    const input = byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'Memory is high' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '' } });

    expect(screen.getByText('Summary is required')).toBeDefined();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('create-alert-rule-summary-error');
  });

  it('targets the shared platform AlertingRule while Source is Platform', () => {
    renderPage();

    expect(
      (byTestId(DataTestIDs.CreateAlertRuleWizard.PlatformTargetInput) as HTMLInputElement).value,
    ).toBe('platform-alert-rules');
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect)).toBeNull();
  });

  it('swaps to the PrometheusRule picker when Source is User', () => {
    renderPage();

    selectUserSource();

    const picker = byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect);
    expect(picker).not.toBeNull();
    expect(picker.textContent).toContain('Select a PrometheusRule');
    expect(picker.getAttribute('aria-invalid')).toBe('true');
    expect(picker.getAttribute('aria-describedby')).toBe('create-alert-rule-prometheus-rule-error');
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PlatformTargetInput)).toBeNull();
  });

  it('asks for a rule selection rather than a namespace when nothing is selected', async () => {
    renderPage();
    fillRequiredFields();
    selectUserSource();
    const toggle = await openRulePicker();
    await act(async () => fireEvent.keyDown(toggle, { key: 'Escape' }));

    expect(screen.getByText('PrometheusRule selection is required')).toBeDefined();
    expect(screen.queryByText('A namespace is required')).toBeNull();
  });

  it('filters PrometheusRules by name or project', async () => {
    renderPage();
    selectUserSource();
    await openRulePicker();
    await screen.findByRole('option', { name: 'create-new' });

    const search = screen.getByRole('textbox', { name: 'Find by name or project' });
    fireEvent.change(search, { target: { value: 'team-a-rules' } });
    expect(screen.getByRole('option', { name: 'team-a-rules' })).toBeDefined();
    expect(screen.queryByRole('option', { name: 'create-new' })).toBeNull();

    fireEvent.change(search, { target: { value: 'TEAM-A' } });
    expect(screen.getByRole('option', { name: 'create-new' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'team-a-rules' })).toBeDefined();
  });

  it('reaches the search field by keyboard and closes on Escape', async () => {
    renderPage();
    selectUserSource();
    const toggle = await openRulePicker();

    const search = screen.getByRole('textbox', { name: 'Find by name or project' });
    fireEvent.keyDown(toggle, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).not.toBe(search);

    fireEvent.keyDown(toggle, { key: 'Tab' });
    expect(document.activeElement).toBe(search);

    // Tab inside the menu must not close it.
    fireEvent.keyDown(search, { key: 'Tab' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    await act(async () => fireEvent.keyDown(search, { key: 'Escape' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows a load error and retries when the projects cannot be fetched', async () => {
    vi.mocked(k8sListItems).mockRejectedValueOnce(new Error('forbidden'));
    renderPage();
    selectUserSource();

    expect(await screen.findByText('Projects could not be loaded.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Projects could not be loaded.')).toBeNull());

    await openRulePicker();
    expect(await screen.findByRole('option', { name: 'create-new' })).toBeDefined();
  });

  it('warns when only some projects could be listed', async () => {
    vi.mocked(k8sListItems)
      .mockResolvedValueOnce([{ metadata: { name: 'team-a' } }, { metadata: { name: 'team-b' } }])
      .mockRejectedValueOnce(forbidden)
      .mockRejectedValueOnce(forbidden)
      .mockResolvedValueOnce([{ metadata: { name: 'create-new', namespace: 'team-b' } }]);
    renderPage();
    selectUserSource();
    await openRulePicker();

    expect(await screen.findByText('Some PrometheusRules could not be listed.')).toBeDefined();
    expect(screen.queryByText('PrometheusRules could not be loaded.')).toBeNull();
    expect(await screen.findByRole('option', { name: 'create-new' })).toBeDefined();
  });

  it('offers to create a PrometheusRule when none exist', async () => {
    vi.mocked(k8sListItems)
      .mockResolvedValueOnce([{ metadata: { name: 'team-a' } }])
      .mockResolvedValueOnce([]);
    renderPage();
    selectUserSource();
    await openRulePicker();

    expect(await screen.findByText('No PrometheusRules found')).toBeDefined();
    expect(screen.getByRole('option', { name: 'Create a new PrometheusRule' })).toBeDefined();
  });

  it('shows a load error but still allows creating a PrometheusRule', async () => {
    vi.mocked(k8sListItems)
      .mockResolvedValueOnce([{ metadata: { name: 'team-a' } }])
      .mockRejectedValueOnce(forbidden)
      .mockRejectedValueOnce(forbidden);
    renderPage();
    selectUserSource();
    await openRulePicker();

    expect(await screen.findByText('PrometheusRules could not be loaded.')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();

    await act(async () =>
      fireEvent.click(screen.getByRole('option', { name: 'Create a new PrometheusRule' })),
    );
    expect(screen.getByRole('dialog')).toBeDefined();
  });

  it('asks for a label name only when the scope or component comes from a label', () => {
    renderPage();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeSelect), {
      target: { value: 'from-label' },
    });
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeLabelInput)).toBeDefined();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeSelect), {
      target: { value: 'namespace' },
    });
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeLabelInput)).toBeNull();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect), {
      target: { value: 'etcd' },
    });
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentLabelInput)).toBeNull();
  });

  it('marks only the empty value field, not the from-label selection', () => {
    renderPage();
    const scopeSelect = () => byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeSelect);
    const componentSelect = () => byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentSelect);

    fireEvent.change(scopeSelect(), { target: { value: 'from-label' } });
    expect(scopeSelect().getAttribute('aria-invalid')).toBe('false');
    expect(
      byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeLabelInput).getAttribute('aria-invalid'),
    ).toBe('true');
    expect(
      screen.getByText('Alert scope label must be a valid Prometheus label name'),
    ).toBeDefined();

    fireEvent.change(componentSelect(), { target: { value: 'from-label' } });
    expect(componentSelect().getAttribute('aria-invalid')).toBe('false');
    expect(
      byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentLabelInput).getAttribute('aria-invalid'),
    ).toBe('true');
    expect(screen.getByText('Component label must be a valid Prometheus label name')).toBeDefined();

    fireEvent.change(componentSelect(), { target: { value: 'custom-component' } });
    expect(componentSelect().getAttribute('aria-invalid')).toBe('false');
    expect(
      byTestId(DataTestIDs.CreateAlertRuleWizard.ComponentValueInput).getAttribute('aria-invalid'),
    ).toBe('true');
    expect(screen.getByText('Component is required')).toBeDefined();
  });

  it('reveals the For controls with the mockup default when firing after a period', () => {
    renderPage();

    expect(
      document.querySelector(
        `[data-test="${DataTestIDs.CreateAlertRuleWizard.FiringDurationInput}"]`,
      ),
    ).toBeNull();

    fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.FiringAfter));

    expect(
      (byTestId(DataTestIDs.CreateAlertRuleWizard.FiringDurationInput) as HTMLInputElement).value,
    ).toBe('5');
    expect(
      (byTestId(DataTestIDs.CreateAlertRuleWizard.FiringDurationUnit) as HTMLSelectElement).value,
    ).toBe('m');
  });

  it('creates the rule with the mapped payload and returns to the rules page', async () => {
    goToReview();

    fireEvent.click(createButton());

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0]).toEqual({
      data: {
        alertingRule: {
          alert: 'HighMemory',
          expr: 'node_memory_usage > 0.9',
          labels: { severity: 'critical' },
          annotations: { summary: 'Memory is high' },
        },
      },
    });
    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/rules'] }));
    await waitFor(() => expect(addToast).toHaveBeenCalledTimes(1));
    expect(addToast.mock.calls[0][0]).toMatchObject({
      variant: 'success',
      timeout: 8000,
      dismissible: true,
      content: 'HighMemory was added to platform-alert-rules.',
    });
    await waitFor(() =>
      expect((document.querySelector('[data-test="location"]') as HTMLElement).textContent).toBe(
        '/monitoring/v2/management/alertrules',
      ),
    );
  });

  it('locks navigation while the create request is in flight', async () => {
    let resolve!: (value: unknown) => void;
    mutateAsync.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolve = res;
        }),
    );
    goToReview();

    fireEvent.click(createButton());

    await waitFor(() =>
      expect(byOuiaId(DataTestIDs.CreateAlertRuleWizard.BackButton).disabled).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((document.querySelector('[data-test="location"]') as HTMLElement).textContent).toBe(
      '/monitoring/v2/management/alertrules/~new',
    );
    expect(navItem('details').disabled).toBe(true);

    resolve({ id: 'rid_created' });

    await waitFor(() =>
      expect((document.querySelector('[data-test="location"]') as HTMLElement).textContent).toBe(
        '/monitoring/v2/management/alertrules',
      ),
    );
  });

  it('shows the server message and stays on the review step when creation fails', async () => {
    mutateAsync.mockRejectedValueOnce({
      response: { status: 409 },
      json: { error: 'alert rule "HighMemory" already exists in group "platform-alert-rules"' },
    });
    goToReview();

    fireEvent.click(createButton());

    await waitFor(() =>
      expect(
        screen.getByText('alert rule "HighMemory" already exists in group "platform-alert-rules"'),
      ).toBeDefined(),
    );
    expect((document.querySelector('[data-test="location"]') as HTMLElement).textContent).toBe(
      '/monitoring/v2/management/alertrules/~new',
    );
    expect(addToast).not.toHaveBeenCalled();
  });

  it('jumps back to the step an Edit step link names', () => {
    goToReview();
    expect(sectionTitle()).toBe('Review and create');

    const editLinks = screen.getAllByRole('button', { name: 'Edit step' });
    fireEvent.click(editLinks[1]);

    expect(sectionTitle()).toBe('Metadata and notifications');
  });

  it('returns to the rules page on Cancel', () => {
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect((document.querySelector('[data-test="location"]') as HTMLElement).textContent).toBe(
      '/monitoring/v2/management/alertrules',
    );
  });

  it('drops the user target when Source goes back to Platform', () => {
    renderPage();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SourceSelect), {
      target: { value: 'user' },
    });
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect)).toBeDefined();

    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SourceSelect), {
      target: { value: 'platform' },
    });
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PrometheusRuleSelect)).toBeNull();
    expect(byTestId(DataTestIDs.CreateAlertRuleWizard.PlatformTargetInput)).toBeDefined();
  });

  it('shows labels and the runbook URL on the review step', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(nextButton());
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: 'Memory is high' },
    });
    const labelInput = byTestId(DataTestIDs.CreateAlertRuleWizard.LabelEntryInput);
    fireEvent.change(labelInput, { target: { value: 'team=platform' } });
    fireEvent.keyDown(labelInput, { key: 'Enter' });
    fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.RunbookToggle));
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.RunbookUrlInput), {
      target: { value: 'https://example.com/runbook' },
    });
    fireEvent.click(nextButton());

    expect(screen.getByText('team=platform')).toBeDefined();
    expect(screen.getByText('https://example.com/runbook')).toBeDefined();
    expect(screen.getByText('Memory is high')).toBeDefined();
  });

  it('names the classification source in the review', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeSelect), {
      target: { value: 'from-label' },
    });
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.AlertScopeLabelInput), {
      target: { value: 'namespace' },
    });
    fireEvent.click(nextButton());
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: 'Memory is high' },
    });
    fireEvent.click(nextButton());

    expect(screen.getByText('From label: namespace')).toBeDefined();
  });

  it('shows the firing period in words in the review', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(byTestId(DataTestIDs.CreateAlertRuleWizard.FiringAfter));
    fireEvent.click(nextButton());
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: 'Memory is high' },
    });
    fireEvent.click(nextButton());

    expect(screen.getByText('5 Minutes')).toBeDefined();
  });

  it('shows trimmed values in the review', () => {
    renderPage();
    fillRequiredFields();
    fireEvent.click(nextButton());
    fireEvent.change(byTestId(DataTestIDs.CreateAlertRuleWizard.SummaryInput), {
      target: { value: '  Memory high  ' },
    });
    fireEvent.click(nextButton());

    expect(screen.getByText('Memory high').textContent).toBe('Memory high');
  });

  it.each(['Critical', 'Warning', 'Info', 'None'])(
    'shows %s in the severity menu and in the toggle with its status icon',
    async (label) => {
      renderPage();

      const toggle = byTestId(DataTestIDs.CreateAlertRuleWizard.SeveritySelect);
      await act(async () => fireEvent.click(toggle));
      const menu = within(screen.getByRole('listbox'));
      fireEvent.click(menu.getByRole('option', { name: label }));

      expect(toggle.querySelector('svg'), 'the toggle should carry the status icon').not.toBeNull();
      expect(toggle.textContent).toBe(label);
    },
  );
});
