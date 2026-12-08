import { useCallback, useEffect, useState } from 'react';

export function useSondeo<T>(fn: () => Promise<T>, intervaloMs = 3_000) {
  const [datos, setDatos] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recargar = useCallback(() => {
    fn()
      .then((d) => {
        setDatos(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [fn]);

  useEffect(() => {
    recargar();
    const t = setInterval(recargar, intervaloMs);
    return () => clearInterval(t);
  }, [recargar, intervaloMs]);

  return { datos, error, recargar };
}
