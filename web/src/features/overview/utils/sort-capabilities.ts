import { ObservabilityCapability } from '@/features/overview/types/types';

export const sortCapabilitiesByName = (
  capabilities: ObservabilityCapability[],
): ObservabilityCapability[] => [...capabilities].sort((a, b) => a.title.localeCompare(b.title));
