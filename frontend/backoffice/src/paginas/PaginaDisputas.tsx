import { useCallback, useEffect, useState } from 'react';
import { FilaDisputa } from '../componentes/FilaDisputa';
import { apiDisputas, type Disputa } from '../servicios/disputas';

// Bandeja del analista de disputas (RF-VEN-09).
export function PaginaDisputas() {
  const [disputas, setDisputas] = useState<Disputa[]>([]);
  const [mensaje, setMensaje] = useState<string | null>('Cargando…');

  const cargar = useCallback(() => {
    apiDisputas
      .abiertas()
      .then((r) => {
        setDisputas(r.items);
        setMensaje(r.items.length ? null : 'No hay disputas abiertas');
      })
      .catch((e: Error) => setMensaje(e.message));
  }, []);

  useEffect(cargar, [cargar]);

  return (
    <section>
      <h2>Disputas abiertas</h2>
      {mensaje && <p>{mensaje}</p>}
      {disputas.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Subpedido</th>
              <th>Motivo</th>
              <th>Abierta</th>
              <th>Resolución</th>
            </tr>
          </thead>
          <tbody>
            {disputas.map((d) => (
              <FilaDisputa
                key={d.id}
                disputa={d}
                alResolver={async (resolucion, monto) => {
                  try {
                    await apiDisputas.resolver(d.id, resolucion, monto);
                    setMensaje(`Disputa resuelta: ${resolucion}`);
                    cargar();
                  } catch (e) {
                    setMensaje((e as Error).message);
                  }
                }}
              />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
