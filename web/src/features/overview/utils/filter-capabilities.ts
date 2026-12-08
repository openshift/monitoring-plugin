import { ObservabilityCapability } from '@/features/overview/types/types';

const searchableText = (capability: ObservabilityCapability): string[] => [
  capability.title,
  capability.description,
  ...(capability.requiredLabels ?? []),
  ...capability.requiredOperators.map((operator) => operator.title),
  ...capability.requiredConfigs.map((config) => config.title),
];

/** Case-insensitive match on title, description, and required labels, operators, and configs. */
export const filterCapabilities = (
  capabilities: ObservabilityCapability[],
  query: string,
): ObservabilityCapability[] => {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return capabilities;
  }
  return capabilities.filter((capability) =>
    searchableText(capability).some((text) => text?.toLowerCase().includes(needle)),
  );
};
