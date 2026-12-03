import { useEffect } from 'react';

import { useBoolean } from '@/shared/hooks/useBoolean';

export const usePluginAvailable = (pluginName: string): [boolean, boolean] => {
  const {
    value: isPluginAvailable,
    setTrue: setPluginAvailable,
    setFalse: setPluginUnavailable,
  } = useBoolean();
  const { value: loading, setFalse: setCompleted } = useBoolean(true);

  useEffect(() => {
    fetch(`/api/plugins/${pluginName}/plugin-manifest.json`)
      .then((response) => (response.status === 200 ? setPluginAvailable() : setPluginUnavailable()))
      .catch(setPluginUnavailable)
      .finally(setCompleted);
  }, [pluginName, setPluginAvailable, setPluginUnavailable, setCompleted]);

  return [isPluginAvailable, loading];
};
