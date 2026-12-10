import { useEffect, useRef, useState } from 'react';
import { useConsulta } from './useConsulta';
import { api, type ItemCarrito } from '../servicios/api';

// La vista pide operaciones al modelo. El backend conserva la copia de deshacer en Redis.
export function useCarrito() {
  const consulta = useConsulta(() => api.carrito(), []);
  const [eliminados, setEliminados] = useState<{ item: ItemCarrito; vence: number }[]>([]);
  const [errorOperacion, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const enCurso = useRef(false);
  useEffect(() => {
    const t = setInterval(
      () => setEliminados((prev) => prev.filter((x) => x.vence > Date.now())),
      250,
    );
    return () => clearInterval(t);
  }, []);
  async function operar(accion: () => Promise<void>) {
    if (enCurso.current) return;
    enCurso.current = true;
    setOcupado(true);
    setError(null);
    try {
      await accion();
      consulta.recargar();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      enCurso.current = false;
      setOcupado(false);
    }
  }
  return {
    ...consulta,
    errorOperacion,
    ocupado,
    eliminados,
    quitar: (item: ItemCarrito) =>
      operar(async () => {
        const vence = Date.now() + 10000;
        await api.quitarDelCarrito(item.productoId);
        setEliminados((prev) => [
          ...prev.filter((x) => x.item.productoId !== item.productoId),
          { item, vence },
        ]);
      }),
    deshacer: (item: ItemCarrito) =>
      operar(async () => {
        await api.deshacerCarrito(item.productoId);
        setEliminados((prev) => prev.filter((x) => x.item.productoId !== item.productoId));
      }),
    cambiar: (item: ItemCarrito, cantidad: number) =>
      operar(() => api.ponerEnCarrito(item.productoId, cantidad)),
  };
}
