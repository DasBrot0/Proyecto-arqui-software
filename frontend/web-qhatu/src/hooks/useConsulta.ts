import { useCallback, useEffect, useState } from 'react';

// View-model mínimo: estado de una llamada asíncrona (cargando, datos, error) para las páginas.
export function useConsulta<T>(cargar: () => Promise<T>, dependencias: unknown[]) {
  const [datos, setDatos] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [falla, setFalla] = useState<Error | null>(null);
  const [cargando, setCargando] = useState(true);

  const ejecutar = useCallback(cargar, dependencias);

  const recargar = useCallback(() => {
    setCargando(true);
    setError(null);
    setFalla(null);
    ejecutar()
      .then(setDatos)
      .catch((e: Error) => {
        // Sin datos viejos: p. ej. la grilla anterior no debe quedar bajo el aviso de modo degradado
        setDatos(null);
        setError(e.message);
        setFalla(e);
      })
      .finally(() => setCargando(false));
  }, [ejecutar]);

  useEffect(recargar, [recargar]);

  return { datos, error, falla, cargando, recargar };
}
