import { isEqual } from 'lodash-es';
import { useMemo, useState } from 'react';

// https://github.com/GoodDollar/useDeepMemo/blob/master/src/useDeepMemo.ts
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const useDeepCompareMemoize = (value: any) => {
  const [memoized, setMemoized] = useState(value);

  if (!isEqual(value, memoized)) {
    // Adjust state during render (https://react.dev/learn/you-might-not-need-an-effect)
    setMemoized(value);
    return value;
  }

  return memoized;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const useDeepMemo = <T>(factory: () => T, dependencies: any): T => {
  /* eslint-disable react-hooks/exhaustive-deps */
  return useMemo(factory, useDeepCompareMemoize(dependencies));
};
