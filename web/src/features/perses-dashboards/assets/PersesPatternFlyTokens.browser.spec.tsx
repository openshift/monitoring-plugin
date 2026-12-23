import { ThemeModeProvider } from '@perses-dev/components/next';
import { defaultComponents } from '@perses-dev/components/next/primitives/defaults';
import { render } from 'vitest-browser-react';

import '@/features/perses-dashboards/assets/perses-patternfly-tokens.css';

const PersesSelect = defaultComponents.Select;
const darkThemeClass = 'pf-v6-theme-dark';

const mappings = [
  ['--perses-border-control', '--pf-t--global--border--color--control--default'],
  ['--perses-focus-ring-color', '--pf-t--global--focus-ring--color--default'],
  ['--perses-bg-overlay', '--pf-t--global--background--color--floating--default'],
  ['--perses-text-primary', '--pf-t--global--text--color--regular'],
];

describe('Perses token overrides', () => {
  afterEach(() => document.documentElement.classList.remove(darkThemeClass));

  it.each(['light', 'dark'] as const)(
    'applies PatternFly %s tokens to Perses popups rendered outside the wrapper',
    async (mode) => {
      document.documentElement.classList.toggle(darkThemeClass, mode === 'dark');
      const screen = await render(
        <ThemeModeProvider mode={mode}>
          <PersesSelect aria-label="Job" defaultOpen items={[{ value: 'a', label: 'Alpha' }]} />
        </ThemeModeProvider>,
      );
      const option = screen.getByRole('option', { name: 'Alpha' }).element();
      const style = getComputedStyle(option);

      expect(screen.container.contains(option)).toBe(false);
      expect(option.closest('[data-perses-mode]')?.getAttribute('data-perses-mode')).toBe(mode);
      for (const [persesToken, patternFlyToken] of mappings) {
        expect(style.getPropertyValue(patternFlyToken)).not.toBe('');
        expect(style.getPropertyValue(persesToken)).toBe(style.getPropertyValue(patternFlyToken));
      }
    },
  );

  it('gives Perses controls their size and border from the Perses base tokens', async () => {
    const screen = await render(
      <ThemeModeProvider mode="light">
        <PersesSelect aria-label="Job" items={[{ value: 'a', label: 'Alpha' }]} />
      </ThemeModeProvider>,
    );
    const field = screen.getByRole('combobox', { name: 'Job' }).element().parentElement;
    if (!field) throw new Error('Expected the Perses select trigger inside its field');
    const style = getComputedStyle(field);

    expect(style.getPropertyValue('--perses-control-size-md')).not.toBe('');
    expect(field.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(parseFloat(style.borderTopWidth)).toBeGreaterThan(0);
  });
});
