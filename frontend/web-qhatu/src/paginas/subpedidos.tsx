import { useState } from 'react';
import { Mensaje } from '../componentes/componentes';
import { useConsulta } from '../hooks/useConsulta';
import { useTiempoReal } from '../hooks/useTiempoReal';
import { api, vendedorActual, type MensajeTiempoReal } from '../servicios/api';

const TEXTO_ESTADO = {
  conectando: 'Conectando…',
  conectado: 'En vivo',
  reconectando: 'Reconectando…',
} as const;

// Página «Subpedidos nuevos» del vendedor (RF-PED-09, ADR-TRE-01). La lista siempre viene de
// GET /v1/vendedor/subpedidos; el aviso en vivo (SubpedidoCreado, PagoConfirmado) solo dispara la
// recarga, y al reconectar también se recarga (ESC-TRE-02).
export function PaginaSubpedidosNuevos() {
  const [vendedorId, setVendedor] = useState(vendedorActual);
  return (
    <section>
      <label>
        Vendedor de demostración
        <select
          value={vendedorId}
          onChange={(e) => {
            const id = e.target.value;
            try {
              localStorage.setItem('qhatu.vendedor', id);
            } catch {}
            setVendedor(id);
          }}
        >
          <option value="44444444-4444-4444-8444-444444444444">Mercado Andino</option>
          <option value="4444444a-4444-4444-8444-44444444444a">Tejidos Puno</option>
          <option value="4444444b-4444-4444-8444-44444444444b">Plata de Catacaos</option>
          <option value="4444444c-4444-4444-8444-44444444444c">Café de Altura</option>
          <option value="4444444d-4444-4444-8444-44444444444d">Andes Outdoor</option>
        </select>
      </label>
      <PanelSubpedidos key={vendedorId} vendedorId={vendedorId} />
    </section>
  );
}
function PanelSubpedidos({ vendedorId }: { vendedorId: string }) {
  const { datos, error, cargando, recargar } = useConsulta(
    () => api.subpedidosVendedor(vendedorId),
    [vendedorId],
  );
  const [avisos, setAvisos] = useState<string[]>([]);

  const alMensaje = (m: MensajeTiempoReal) => {
    if (m.tipo === 'SubpedidoCreado' || m.tipo === 'PagoConfirmado') {
      const id = String(m.datos.subpedidoId ?? m.datos.pedidoId ?? '').slice(0, 8);
      setAvisos((a) =>
        [`${m.tipo} ${id} · ${new Date(m.ocurridoEn).toLocaleTimeString()}`, ...a].slice(0, 5),
      );
      recargar();
    }
    if (m.tipo === 'DisputaAbierta' || m.tipo === 'DisputaResuelta') {
      setAvisos((a) =>
        [`${m.tipo} del subpedido ${String(m.datos.subpedidoId).slice(0, 8)}`, ...a].slice(0, 5),
      );
      recargar();
    }
  };
  const estado = useTiempoReal(vendedorId, alMensaje, recargar);

  const nuevos = datos?.items.filter((s) => s.estado === 'en_preparacion') ?? [];
  return (
    <section className="panel">
      <h1>Subpedidos nuevos</h1>
      <p className={`conexion ${estado}`}>{TEXTO_ESTADO[estado]}</p>
      {avisos.length > 0 && (
        <ul className="avisos">
          {avisos.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      )}
      <Mensaje error={error} cargando={cargando && !datos} />
      {datos && !nuevos.length && <p className="mensaje">No tienes subpedidos por despachar.</p>}
      <ul className="lista-subpedidos">
        {nuevos.map((s) => (
          <li key={s.subpedidoId}>
            Subpedido {s.subpedidoId.slice(0, 8)} · {s.items.reduce((n, i) => n + i.cantidad, 0)}{' '}
            unidad(es) · {s.estado}
          </li>
        ))}
      </ul>
    </section>
  );
}
