import { useEffect } from 'react';
import { api } from '../servicios/api';
import { useConsulta } from '../hooks/useConsulta';
import { formatearPrecio, Mensaje } from '../componentes/componentes';

export function PaginaPedidos() {
  const { datos, error, cargando, recargar } = useConsulta(() => api.pedidos(), []);
  useEffect(() => {
    const t = setInterval(recargar, 3000);
    return () => clearInterval(t);
  }, [recargar]);
  return (
    <section>
      <h1>Mis pedidos</h1>
      <Mensaje error={error} cargando={cargando && !datos} />
      {datos?.items.length === 0 && <p>Todavía no tienes pedidos.</p>}
      {datos?.items.map((p) => (
        <article className="grupo" key={p.pedidoId}>
          <h2>Pedido {p.pedidoId.slice(0, 8)}</h2>
          <p>
            {p.estado} · {new Date(p.creadoEn).toLocaleString()}
          </p>
          <p>
            Productos {formatearPrecio(p.subtotal)} · Envío {formatearPrecio(p.envio)} · Total{' '}
            {formatearPrecio(p.total)}
          </p>
          {p.subpedidos.map((s) => (
            <p key={s.subpedidoId}>
              Subpedido {s.subpedidoId.slice(0, 8)} · {s.estado} · Envío {formatearPrecio(s.envio)}
              {s.tarifaRespaldo && <strong> · Tarifa estimada de respaldo</strong>}
            </p>
          ))}
          <small>{p.pedidoId}</small>
        </article>
      ))}
    </section>
  );
}
