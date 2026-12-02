import { Attribute, Filters } from '@/features/logging/components/filters/filter-types';

// Keeps selected filter values whose options have not loaded yet, which expanding only the
// listed selections would drop
export const preserveUnlistedSelections = ({
  filters,
  expandSelection,
  listedSelections,
  expandedSelections,
}: {
  filters: Filters;
  expandSelection: NonNullable<Attribute['expandSelection']>;
  listedSelections: Iterable<string>;
  expandedSelections: Map<string, Set<string>>;
}): Map<string, Set<string>> => {
  const listedExpanded = expandSelection(new Set(listedSelections));
  const result = new Map<string, Set<string>>();

  for (const [key, values] of expandedSelections) {
    const merged = new Set(values);
    const listed = listedExpanded.get(key);
    for (const filterValue of filters[key] ?? []) {
      if (!listed?.has(filterValue)) {
        merged.add(filterValue);
      }
    }
    result.set(key, merged);
  }

  return result;
};
