import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const tokenNames = (css: string) => new Set(css.match(/--perses-[a-z0-9-]+(?=\s*:)/g));

describe('perses-patternfly-tokens.css', () => {
  it('maps every Perses semantic token to a PatternFly token', () => {
    const semantic = tokenNames(
      readFileSync(
        resolve(process.cwd(), 'node_modules/@perses-dev/design-tokens/dist/css/semantic.css'),
        'utf8',
      ),
    );
    const mapped = tokenNames(
      readFileSync(resolve(__dirname, 'perses-patternfly-tokens.css'), 'utf8'),
    );

    expect(semantic.size).toBeGreaterThan(0);
    expect([...semantic].filter((name) => !mapped.has(name))).toEqual([]);
  });
});
