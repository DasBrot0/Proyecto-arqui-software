import { Estrellas, InsigniaVerificado, Mensaje, Reputacion } from '../componentes/componentes';
import { useConsulta } from '../hooks/useConsulta';
import { api, ErrorApi } from '../servicios/api';

// Perfil público del vendedor: datos y reputación con Cache-Aside de 30 s (ESC-VEN-03) y sus
// reseñas (RF-VEN-05). No lista sus productos: la búsqueda no filtra por vendedor y no se agregan
// endpoints para esta vista.
export function PaginaVendedor({
  vendedorId,
  alVolver,
}: {
  vendedorId: string;
  alVolver: () => void;
}) {
  const perfil = useConsulta(() => api.perfilVendedor(vendedorId), [vendedorId]);
  const resenas = useConsulta(() => api.resenasVendedor(vendedorId), [vendedorId]);
  const sinPerfil = perfil.falla instanceof ErrorApi && perfil.falla.estado === 404;
  return (
    <section>
      <button className="enlace volver" onClick={alVolver}>
        ← Volver
      </button>
      {sinPerfil ? (
        <p className="vacio">Vendedor sin perfil público.</p>
      ) : (
        <Mensaje error={perfil.error} cargando={perfil.cargando} />
      )}
      {perfil.datos && (
        <>
          <header className="perfil-vendedor">
            <div className="avatar" aria-hidden>
              {perfil.datos.nombre.trim().charAt(0).toUpperCase()}
            </div>
            <div>
              <h1>{perfil.datos.nombre}</h1>
              {perfil.datos.estado === 'VERIFICADO' && <InsigniaVerificado />}
              <p>
                <Reputacion {...perfil.datos.reputacion} />
              </p>
            </div>
          </header>
          <h2>Reseñas de compradores</h2>
          <Mensaje error={resenas.error} cargando={resenas.cargando} />
          {resenas.datos && resenas.datos.items.length === 0 && (
            <p className="vacio">
              Este vendedor aún no tiene reseñas. Solo puede reseñar quien recibió un pedido suyo.
            </p>
          )}
          <ul className="resenas">
            {resenas.datos?.items.map((r) => (
              <li key={r.id}>
                <div className="resena-cabecera">
                  <Estrellas valor={r.calificacion} />
                  <time dateTime={r.creadaEn}>
                    {new Date(r.creadaEn).toLocaleDateString('es-PE', { dateStyle: 'medium' })}
                  </time>
                </div>
                {r.comentario && <p>{r.comentario}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
