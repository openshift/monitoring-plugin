import { useCallback, useRef, useState } from 'react';

import { Attribute, Filters, Option } from '@/features/logging/components/filters/filter-types';
import { useBoolean } from '@/features/logging/hooks/useBoolean';

type UseAttributeValueDataHookResult = {
  getAttributeOptions: (filters?: Filters) => void;
  attributeOptions: Array<Option>;
  attributeError: Error | undefined;
  attributeLoading: boolean;
  attributeLoadingMore: boolean;
};

const uniqueOptions = (options: Array<Option>): Array<Option> =>
  Array.from(new Set(options.map(({ option, value }) => `${option}|||${value}`))).map((str) => {
    const [option, value] = str.split('|||');
    return { option, value };
  });

export const useAttributeValueData = (attribute: Attribute): UseAttributeValueDataHookResult => {
  const [attributeOptions, setAttributeOptions] = useState<Array<Option>>([]);
  const { value: attributeLoading, setValue: setAttributeLoading } = useBoolean(true);
  const { value: attributeLoadingMore, setValue: setAttributeLoadingMore } = useBoolean(false);
  const [attributeError, setAttributeError] = useState<Error | undefined>();
  const requestIdRef = useRef(0);

  const getAttributeOptions = useCallback(
    (filters?: Filters) => {
      // ignore stale responses, e.g. after a tenant change
      const requestId = ++requestIdRef.current;
      const isCurrent = () => requestId === requestIdRef.current;

      setAttributeError(undefined);
      if (attribute.options) {
        if (Array.isArray(attribute.options)) {
          setAttributeLoading(false);
          setAttributeLoadingMore(false);
          setAttributeOptions(uniqueOptions(attribute.options));
        } else {
          setAttributeOptions([]);
          setAttributeLoading(true);
          setAttributeLoadingMore(false);

          const onPartial = (partialOptions: Array<Option>) => {
            // avoid flashing the empty state while slower sources are pending
            if (!isCurrent() || partialOptions.length === 0) {
              return;
            }
            setAttributeOptions(uniqueOptions(partialOptions));
            setAttributeLoading(false);
            setAttributeLoadingMore(true);
          };

          attribute
            .options(filters, onPartial)
            .then((asyncOptions) => {
              if (isCurrent()) {
                setAttributeOptions(uniqueOptions(asyncOptions ?? []));
              }
            })
            .catch((searchError) => {
              if (!isCurrent()) {
                return;
              }
              try {
                const jsonError = JSON.parse(searchError.message);
                setAttributeError(jsonError.message || searchError);
              } catch {
                setAttributeError(searchError);
              }
            })
            .finally(() => {
              if (isCurrent()) {
                setAttributeLoading(false);
                setAttributeLoadingMore(false);
              }
            });
        }
      }
    },
    [attribute, setAttributeLoading, setAttributeLoadingMore],
  );

  return {
    getAttributeOptions,
    attributeOptions,
    attributeError,
    attributeLoading,
    attributeLoadingMore,
  };
};
