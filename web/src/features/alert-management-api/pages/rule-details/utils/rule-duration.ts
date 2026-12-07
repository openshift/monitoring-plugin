import { formatPrometheusDuration } from '@/shared/console/console-shared/src/datetime/prometheus';

/**
 * Formats a rule duration reported by the API, in seconds. The shared formatter
 * floors at one second, so sub-second durations (e.g. `500ms`) would render as
 * an empty string; fall back to milliseconds for those.
 */
export const formatRuleDuration = (seconds: number): string => {
  const milliseconds = Math.round(seconds * 1000);
  if (milliseconds === 0) {
    return '0s';
  }
  return formatPrometheusDuration(milliseconds) || `${milliseconds}ms`;
};
