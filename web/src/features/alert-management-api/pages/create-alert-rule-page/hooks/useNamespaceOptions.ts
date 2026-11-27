import { k8sListItems } from '@openshift-console/dynamic-plugin-sdk';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { ProjectModel } from '@/shared/console/models';

export const useNamespaceOptions = () => {
  const query = useQuery({
    queryKey: ['projects'],
    queryFn: () => k8sListItems({ model: ProjectModel, queryParams: {} }),
  });

  const namespaces = useMemo(
    () =>
      [
        ...new Set(
          (query.data ?? []).flatMap((project) =>
            project.metadata?.name ? [project.metadata.name] : [],
          ),
        ),
      ].sort(),
    [query.data],
  );

  return { namespaces };
};
