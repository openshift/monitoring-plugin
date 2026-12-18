import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const E2E_DIR = __dirname;

// A suite is a directory with a `requires` file listing the cluster components it needs
// (scripts/cluster/components); scripts/e2e reads the same file to set them up.
export const availableSuites = (dir = E2E_DIR): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(path.join(dir, name, 'requires')))
    .sort();

export const selectSuites = (requested: string | undefined, available: string[]): string[] => {
  const names = [...new Set((requested ?? '').split(/\s+/).filter(Boolean))];
  if (names.length === 0) {
    return available;
  }
  const unknown = names.filter((name) => !available.includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown suite(s) in E2E_SUITES: ${unknown.join(', ')}. ` +
        `Available suites: ${available.join(', ')}`,
    );
  }
  return names;
};
