import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Resolve the `@/*` path alias from tsconfig.json natively (Vite 8+).
    tsconfigPaths: true,
  },
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    server: {
      deps: {
        // Let Vite handle the CSS imported by PatternFly's MenuToggle style module.
        inline: [/@patternfly\/react-styles\/css\/components\/MenuToggle\//],
      },
    },
    include: ['src/**/*.spec.{ts,tsx}', 'eslint-rules/**/*.spec.ts', 'e2e/**/*.spec.ts'],
    exclude: [...configDefaults.exclude, 'src/**/*.browser.spec.tsx', 'e2e/**/*.e2e.spec.ts'],
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.spec.{ts,tsx}', 'src/**/*.d.ts', 'src/**/test-utils/**'],
    },
  },
});
