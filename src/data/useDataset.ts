import { useEffect, useState } from 'react';
import { loadDataset, type Dataset } from './dataset';

export function useDataset() {
  const [ds, setDs] = useState<Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    loadDataset()
      .then((d) => alive && setDs(d))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);
  return { ds, error };
}
