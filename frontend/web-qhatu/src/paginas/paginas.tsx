import { useCallback, useState, type FormEvent } from 'react';
import { useCarrito } from '../hooks/useCarrito';
import { EstadoDelPago, esFinal } from '../componentes/estado-pago';
import {
  formatearPrecio,
  Mensaje,
  TarjetaProducto,
  TEXTO_ESTADO,
  VendidoPor,
  VisualProducto,
} from '../componentes/componentes';
import {
  AvisoModoBusqueda,
  CargandoBusqueda,
  QuisisteDecir,
  useDemora,
  useRecuperacionBusqueda,
} from '../componentes/aviso-busqueda';
import { NavegacionDegradada } from '../componentes/navegacion-categorias';
import { useConsulta } from '../hooks/useConsulta';
import {
  api,
  ErrorApi,
  RESULTADOS_POR_PAGINA,
  type EstadoPago,
  type ItemCarrito,
  type NodoCategoria,
} from '../servicios/api';

// Búsqueda (RF-CAT-04). Si OpenSearch no responde, svc-busqueda degrada en cascada (ESC-CAT-01;
// docs/busqueda/README.md) y la página lo muestra: copia reciente (`cache`) o búsqueda básica
// (`basico`) con un aviso, y solo si todo falla (503) la navegación por categorías de
// svc-catalogo. El texto y la categoría llegan del encabezado (caja de búsqueda y categorías).
export function PaginaBusqueda({
  texto,
  categoria,
  pagina,
  alCambiarPagina,
  alBuscar,
  alAbrir,
  alVerVendedor,
}: {
  texto: string;
  categoria: NodoCategoria | null;
  pagina: number;
  alCambiarPagina: (pagina: number) => void;
  alBuscar: (texto: string) => void;
  alAbrir: (id: string) => void;
  alVerVendedor: (vendedorId: string) => void;
}) {
  const consultar = () => api.buscar(texto, 'relevancia', categoria?.id, pagina);
  const { datos, error, falla, cargando, recargar } = useConsulta(consultar, [
    texto,
    categoria?.id,
    pagina,
  ]);
  // Más de 1.2 s esperando: OpenSearch no respondió a tiempo y el servidor prueba alternativas
  const demorada = useDemora(cargando);
  // En modo cache/basico se vuelve a probar la búsqueda completa en segundo plano
  const recuperada = useRecuperacionBusqueda(datos, consultar);
  // 503 (último nivel de la cascada) o 502/504 si svc-busqueda no responde: en ambos casos se
  // navega por categorías, que sirve svc-catalogo
  const degradada = falla instanceof ErrorApi && falla.noDisponible;
  return (
    <section>
      <div className="cabecera-resultados">
        <h1>
          {texto ? `Resultados para «${texto}»` : (categoria?.nombre ?? 'Todos los productos')}
        </h1>
        {datos && (
          <p>
            {datos.total} {datos.total === 1 ? 'producto' : 'productos'}
          </p>
        )}
      </div>
      {degradada ? (
        <NavegacionDegradada
          key={categoria?.id}
          reintentarEn={(falla as ErrorApi).reintentarEn}
          alReintentar={recargar}
          alAbrir={alAbrir}
          categoriaInicial={categoria}
        />
      ) : cargando ? (
        <CargandoBusqueda demorada={demorada} />
      ) : (
        <Mensaje error={error} />
      )}
      {datos && !cargando && (
        <AvisoModoBusqueda datos={datos} recuperada={recuperada} alVerCompleta={recargar} />
      )}
      {datos?.sugerenciaCorreccion && !cargando && (
        <QuisisteDecir sugerencia={datos.sugerenciaCorreccion} alElegir={alBuscar} />
      )}
      {datos && datos.total === 0 && (
        <p className="vacio">
          No encontramos productos{texto ? ` para «${texto}»` : ''}.{' '}
          {datos.modo === 'basico'
            ? 'La búsqueda básica no corrige errores de tipeo: revisa cómo está escrita cada palabra o prueba con menos palabras.'
            : 'Prueba con otra palabra o categoría.'}
        </p>
      )}
      <div className="grilla">
        {datos?.items.map((p) => (
          <TarjetaProducto
            key={p.productoId}
            producto={p}
            alAbrir={alAbrir}
            alVerVendedor={alVerVendedor}
          />
        ))}
      </div>
      {datos && (
        <Paginado
          pagina={pagina}
          paginas={Math.ceil(datos.total / RESULTADOS_POR_PAGINA)}
          alCambiar={alCambiarPagina}
        />
      )}
    </section>
  );
}

// Paginado de resultados (svc-busqueda devuelve páginas de 24). Cada página es una URL
// (?pagina=2), así «Atrás» del navegador vuelve a la anterior.
function Paginado({
  pagina,
  paginas,
  alCambiar,
}: {
  pagina: number;
  paginas: number;
  alCambiar: (pagina: number) => void;
}) {
  if (paginas <= 1 && pagina <= 1) return null;
  const numeros = Array.from({ length: paginas }, (_, i) => i + 1);
  return (
    <nav className="paginado" aria-label="Páginas de resultados">
      <button disabled={pagina <= 1} onClick={() => alCambiar(pagina - 1)}>
        ← Anterior
      </button>
      {numeros.map((n) => (
        <button
          key={n}
          className="chip"
          aria-pressed={n === pagina}
          aria-current={n === pagina ? 'page' : undefined}
          onClick={() => alCambiar(n)}
        >
          {n}
        </button>
      ))}
      <button disabled={pagina >= paginas} onClick={() => alCambiar(pagina + 1)}>
        Siguiente →
      </button>
    </nav>
  );
}

// Ficha de producto (RF-CAT-07), servida por svc-catalogo con Cache-Aside.
export function PaginaFicha({
  productoId,
  alVolver,
  alAbrir,
  alVerVendedor,
}: {
  productoId: string;
  alVolver: () => void;
  alAbrir?: (id: string) => void;
  alVerVendedor?: (vendedorId: string) => void;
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
      <button className="enlace volver" onClick={alVolver}>
        ← Volver a los resultados
      </button>
      <Mensaje error={error} cargando={cargando} />
      {datos && (
        <article className="ficha">
          <VisualProducto titulo={datos.titulo} categoriaId={datos.categoriaId} />
          <div className="ficha-info">
            <h1>{datos.titulo}</h1>
            <p className="precio precio-grande">{formatearPrecio(datos.precio)}</p>
            <p className={`disponibilidad ${datos.estado}`}>
              {datos.estado === 'disponible' ? 'En stock' : TEXTO_ESTADO[datos.estado]}
              {/* Cambia tras una compra sin esperar el TTL de 60 s: la invalidación de Cache-Aside
                se ve en la página (ESC-CAT-03) */}
              {datos.unidadesVendidas > 0 && (
                <span className="vendidos">
                  {' '}
                  · {datos.unidadesVendidas} {datos.unidadesVendidas === 1 ? 'vendido' : 'vendidos'}
                </span>
              )}
            </p>
            <button
              className="boton-primario boton-grande"
              disabled={datos.estado !== 'disponible'}
              onClick={agregar}
            >
              {datos.estado === 'disponible' ? 'Agregar al carrito' : 'Agotado'}
            </button>
            {aviso && (
              <p className="mensaje" role="status">
                {aviso}
              </p>
            )}
            {alVerVendedor && (
              <VendidoPor vendedorId={datos.vendedorId} alVerVendedor={alVerVendedor} completo />
            )}
            <h2 className="subtitulo">Descripción</h2>
            {/* La descripción ya llega sanitizada por svc-catalogo con lista blanca (ADR-TAC-CAT-06,
              alternativa elegida: sanitizar al guardar). La suite de 118 cargas XSS de
              svc-catalogo/test/integracion/xss.test.ts verifica que solo lleguen p, br, strong,
              em, ul, ol y li sin atributos; por eso aquí se puede insertar como HTML. */}
            <div className="descripcion" dangerouslySetInnerHTML={{ __html: datos.descripcion }} />
          </div>
        </article>
      )}
      {alAbrir && (
        <ProductosSimilares
          productoId={productoId}
          alAbrir={alAbrir}
          alVerVendedor={alVerVendedor}
        />
      )}
    </section>
  );
}

// «Productos similares» de la ficha (svc-busqueda, ADR-CAT-10). Si falla, la sección no aparece.
function ProductosSimilares({
  productoId,
  alAbrir,
  alVerVendedor,
}: {
  productoId: string;
  alAbrir: (id: string) => void;
  alVerVendedor?: (vendedorId: string) => void;
}) {
  const { datos } = useConsulta(() => api.similares(productoId), [productoId]);
  if (!datos?.items.length) return null;
  return (
    <aside className="similares">
      <h2>Productos similares</h2>
      <div className="grilla">
        {datos.items.map((p) => (
          <TarjetaProducto
            key={p.productoId}
            producto={p}
            alAbrir={alAbrir}
            alVerVendedor={alVerVendedor}
          />
        ))}
      </div>
    </aside>
  );
}

// Carrito y checkout (RF-PED-01 a RF-PED-05). El precio se recalcula en el servidor.
export function PaginaCarrito() {
  const modelo = useCarrito();
  const { datos, error, cargando, recargar } = modelo;
  const [resultado, setResultado] = useState<string | null>(null);
  const [clave, setClave] = useState(() => crypto.randomUUID());
  const [pago, setPago] = useState<{ enviadoEn: number; pedidoId: string | null } | null>(null);
  const [estadoPago, setEstadoPago] = useState<EstadoPago | 'enviando' | null>(null);
  const pagoEnCurso = pago !== null && (estadoPago === null || !esFinal(estadoPago));
  const alCambiarEstado = useCallback((e: EstadoPago | 'enviando') => {
    setEstadoPago(e);
    if (esFinal(e)) setClave(crypto.randomUUID());
  }, []);

  const pagar = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pagoEnCurso) return;
    const form = new FormData(e.currentTarget);
    setResultado(null);
    setEstadoPago('enviando');
    setPago({ enviadoEn: performance.now(), pedidoId: null });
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
      setPago((p) => (p ? { ...p, pedidoId: r.pedido.pedidoId } : p));
      recargar();
    } catch (err) {
      setPago(null);
      setEstadoPago(null);
      setResultado(
        err instanceof ErrorApi && err.estado === 409
          ? `El precio o el stock cambió: ${err.message}`
          : (err as Error).message,
      );
    }
  };

  const reintentar = () => {
    setPago(null);
    setEstadoPago(null);
    setClave(crypto.randomUUID());
    recargar();
  };

  // Solo para mostrar: el monto que se cobra lo calcula svc-pedidos en el checkout
  const subtotal = (datos?.grupos ?? []).reduce(
    (s, g) => s + Math.round(Number(g.subtotal) * 100),
    0,
  );

  return (
    <section>
      <h1>Carrito</h1>
      {modelo.errorOperacion && <p role="alert">{modelo.errorOperacion}</p>}
      {modelo.eliminados.map(({ item }) => (
        <p className="mensaje" role="status" key={item.productoId}>
          Producto eliminado · cantidad {item.cantidad}.{' '}
          <button disabled={modelo.ocupado} onClick={() => modelo.deshacer(item)}>
            Deshacer
          </button>
        </p>
      ))}
      {pago?.pedidoId && (
        <p>
          <a href="/pedidos">Ver detalle del pedido, envío y total</a>
        </p>
      )}
      {pago && (
        <EstadoDelPago
          key={pago.enviadoEn}
          pedidoId={pago.pedidoId}
          enviadoEn={pago.enviadoEn}
          alCambiar={alCambiarEstado}
          alReintentar={reintentar}
        />
      )}
      <Mensaje error={error} cargando={cargando} />
      {datos && datos.items.length === 0 && !pago && (
        <p className="vacio">Tu carrito está vacío. Busca un producto y agrégalo desde su ficha.</p>
      )}
      {datos && datos.items.length > 0 && (
        <div className="carrito">
          <div>
            {datos.grupos.map((g) => (
              <div key={g.vendedorId} className="grupo">
                <TituloGrupo vendedorId={g.vendedorId} />
                <ul className="lineas-carrito">
                  {g.items.map((i) => (
                    <LineaCarrito
                      key={i.productoId}
                      item={i}
                      alQuitar={() => modelo.quitar(i)}
                      ocupado={modelo.ocupado || pagoEnCurso}
                      alCambiar={(cantidad) => modelo.cambiar(i, cantidad)}
                    />
                  ))}
                </ul>
                <p className="subtotal-grupo">Subtotal: {formatearPrecio(g.subtotal)}</p>
              </div>
            ))}
          </div>
          <aside className="resumen" aria-label="Resumen del pedido">
            <h2>Resumen</h2>
            <p className="resumen-fila">
              <span>Subtotal</span>
              <span>{formatearPrecio(subtotal / 100)}</span>
            </p>
            <p className="nota">El precio, el stock y el envío se confirman al pagar.</p>
            <form className="checkout" onSubmit={pagar}>
              <label>
                Distrito
                <input name="distrito" required defaultValue="Miraflores" />
              </label>
              <label>
                Dirección
                <input name="direccion" placeholder="Av. Larco 123" required />
              </label>
              <label>
                Correo
                <input name="correo" type="email" placeholder="tu@correo.com" required />
              </label>
              <button
                type="submit"
                className="boton-primario boton-grande"
                disabled={pagoEnCurso}
                title={pagoEnCurso ? 'Tu pago está en curso: no vuelvas a pagar' : undefined}
              >
                {pagoEnCurso ? 'Pago en curso…' : 'Pagar con pago protegido'}
              </button>
            </form>
          </aside>
        </div>
      )}
      {resultado && (
        <p className="mensaje" role="status">
          {resultado}
        </p>
      )}
    </section>
  );
}

// Grupo del carrito: nombre de la tienda si tiene perfil público; si no, el id abreviado
function TituloGrupo({ vendedorId }: { vendedorId: string }) {
  const { datos } = useConsulta(() => api.perfilVendedor(vendedorId), [vendedorId]);
  return <h2>{datos?.nombre ?? `Vendedor ${vendedorId.slice(0, 8)}`}</h2>;
}

// Línea del carrito: el título se lee de la ficha vigente (svc-pedidos solo devuelve el id)
function LineaCarrito({
  item,
  alQuitar,
  alCambiar,
  ocupado,
}: {
  item: ItemCarrito;
  alQuitar: () => void;
  alCambiar: (cantidad: number) => void;
  ocupado: boolean;
}) {
  const { datos } = useConsulta(() => api.ficha(item.productoId), [item.productoId]);
  const titulo = datos?.titulo ?? item.titulo ?? item.productoId;
  return (
    <li>
      <VisualProducto titulo={titulo} categoriaId={datos?.categoriaId} />
      <span className="linea-info">
        <strong>{titulo}</strong>
        <span>
          {item.cantidad} × {item.precio ? formatearPrecio(item.precio) : '—'}
        </span>
      </span>
      <label>
        Cantidad
        <input
          aria-label={'Cantidad de ' + titulo}
          type="number"
          min="1"
          max="99"
          defaultValue={item.cantidad}
          key={item.cantidad}
          disabled={ocupado}
          onBlur={(e) => {
            if (Number(e.target.value) !== item.cantidad) alCambiar(Number(e.target.value));
          }}
        />
      </label>
      <button className="enlace" disabled={ocupado} onClick={alQuitar}>
        Quitar
      </button>
    </li>
  );
}
