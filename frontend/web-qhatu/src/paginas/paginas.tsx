import { useState, type FormEvent } from 'react';
import {
  CajaBusqueda,
  formatearPrecio,
  Mensaje,
  TarjetaProducto,
} from '../componentes/componentes';
import { NavegacionDegradada } from '../componentes/navegacion-categorias';
import { useConsulta } from '../hooks/useConsulta';
import { api, ErrorApi } from '../servicios/api';

// Búsqueda (RF-CAT-04): si la búsqueda está en modo degradado (503, ESC-CAT-01), se muestra la
// navegación por categorías de svc-catalogo, que no depende de OpenSearch.
export function PaginaBusqueda({ alAbrir }: { alAbrir: (id: string) => void }) {
  const [texto, setTexto] = useState('');
  const { datos, error, falla, cargando, recargar } = useConsulta(() => api.buscar(texto), [texto]);
  const degradada = falla instanceof ErrorApi && falla.estado === 503;
  return (
    <section>
      <CajaBusqueda alBuscar={setTexto} />
      {degradada ? (
        <NavegacionDegradada
          reintentarEn={(falla as ErrorApi).reintentarEn}
          alReintentar={recargar}
          alAbrir={alAbrir}
        />
      ) : (
        <Mensaje error={error} cargando={cargando} />
      )}
      {datos && <p>{datos.total} resultados</p>}
      <div className="grilla">
        {datos?.items.map((p) => (
          <TarjetaProducto key={p.productoId} producto={p} alAbrir={alAbrir} />
        ))}
      </div>
    </section>
  );
}

// Ficha de producto (RF-CAT-07), servida por svc-catalogo con Cache-Aside.
export function PaginaFicha({
  productoId,
  alVolver,
  alAbrir,
}: {
  productoId: string;
  alVolver: () => void;
  alAbrir?: (id: string) => void;
}) {
  const { datos, error, cargando } = useConsulta(() => api.ficha(productoId), [productoId]);
  const [aviso, setAviso] = useState<string | null>(null);
  const agregar = async () => {
    try {
      await api.ponerEnCarrito(productoId, 1);
      setAviso('Agregado al carrito');
    } catch (e) {
      setAviso((e as Error).message);
    }
  };
  return (
    <section>
      <button onClick={alVolver}>← Volver</button>
      <Mensaje error={error} cargando={cargando} />
      {datos && (
        <article className="ficha">
          <h2>{datos.titulo}</h2>
          <p className="precio">{formatearPrecio(datos.precio)}</p>
          {/* La descripción ya llega sanitizada por svc-catalogo con lista blanca (ADR-TAC-CAT-06,
              alternativa elegida: sanitizar al guardar). La suite de 118 cargas XSS de
              svc-catalogo/test/integracion/xss.test.ts verifica que solo lleguen p, br, strong,
              em, ul, ol y li sin atributos; por eso aquí se puede insertar como HTML. */}
          <div dangerouslySetInnerHTML={{ __html: datos.descripcion }} />
          <button disabled={datos.estado !== 'disponible'} onClick={agregar}>
            {datos.estado === 'disponible' ? 'Agregar al carrito' : 'Agotado'}
          </button>
          {aviso && <p className="mensaje">{aviso}</p>}
        </article>
      )}
      {alAbrir && <ProductosSimilares productoId={productoId} alAbrir={alAbrir} />}
    </section>
  );
}

// «Productos similares» de la ficha (svc-busqueda, ADR-CAT-10). Si falla, la sección no aparece.
function ProductosSimilares({
  productoId,
  alAbrir,
}: {
  productoId: string;
  alAbrir: (id: string) => void;
}) {
  const { datos } = useConsulta(() => api.similares(productoId), [productoId]);
  if (!datos?.items.length) return null;
  return (
    <aside>
      <h3>Productos similares</h3>
      <div className="grilla">
        {datos.items.map((p) => (
          <TarjetaProducto key={p.productoId} producto={p} alAbrir={alAbrir} />
        ))}
      </div>
    </aside>
  );
}

// Carrito y checkout (RF-PED-01 a RF-PED-05). El precio se recalcula en el servidor.
export function PaginaCarrito() {
  const { datos, error, cargando, recargar } = useConsulta(() => api.carrito(), []);
  const [resultado, setResultado] = useState<string | null>(null);
  const [clave] = useState(() => crypto.randomUUID());

  const pagar = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    try {
      const r = await api.checkout(
        {
          direccionEntrega: {
            distrito: String(form.get('distrito')),
            direccion: String(form.get('direccion')),
          },
          contacto: { correo: String(form.get('correo')) },
        },
        clave,
      );
      setResultado(`Pedido ${r.pedido.pedidoId} en estado ${r.pedido.estado}`);
      recargar();
    } catch (err) {
      setResultado(
        err instanceof ErrorApi && err.estado === 409
          ? `El precio o el stock cambió: ${err.message}`
          : (err as Error).message,
      );
    }
  };

  return (
    <section>
      <h2>Carrito</h2>
      <Mensaje error={error} cargando={cargando} />
      {datos?.grupos.map((g) => (
        <div key={g.vendedorId} className="grupo">
          <h3>Vendedor {g.vendedorId.slice(0, 8)}</h3>
          <ul>
            {g.items.map((i) => (
              <li key={i.productoId}>
                {i.titulo ?? i.productoId} × {i.cantidad}
                {i.precio && ` — ${formatearPrecio(i.precio)}`}{' '}
                <button onClick={() => api.quitarDelCarrito(i.productoId).then(recargar)}>
                  Quitar
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {datos && datos.items.length > 0 && (
        <form className="checkout" onSubmit={pagar}>
          <input name="distrito" placeholder="Distrito" required defaultValue="Miraflores" />
          <input name="direccion" placeholder="Dirección" required />
          <input name="correo" type="email" placeholder="Correo" required />
          <button type="submit">Pagar con pago protegido</button>
        </form>
      )}
      {resultado && <p className="mensaje">{resultado}</p>}
    </section>
  );
}
