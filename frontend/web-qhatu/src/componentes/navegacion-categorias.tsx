import { useState } from 'react';
import { useConsulta } from '../hooks/useConsulta';
import { api, type NodoCategoria } from '../servicios/api';
import { Mensaje, TarjetaProducto } from './componentes';

// Modo degradado de la búsqueda (ESC-CAT-01, ADR-TAC-CAT-01): cuando svc-busqueda responde 503,
// el comprador sigue navegando por el árbol de categorías y abriendo fichas. Todo esto lo sirve
// svc-catalogo desde PostgreSQL (árbol y fichas con Cache-Aside en Redis), sin OpenSearch.
export function NavegacionDegradada({
  reintentarEn,
  alReintentar,
  alAbrir,
  categoriaInicial = null,
}: {
  reintentarEn?: number;
  alReintentar: () => void;
  alAbrir: (id: string) => void;
  categoriaInicial?: NodoCategoria | null;
}) {
  const arbol = useConsulta(() => api.categorias(), []);
  const [categoria, setCategoria] = useState<NodoCategoria | null>(categoriaInicial);
  return (
    <div className="degradada">
      <p className="mensaje" role="status">
        La búsqueda por texto no está disponible ahora
        {reintentarEn ? `; vuelve a intentar en ${reintentarEn} s` : ''}. Mientras tanto, explora
        por categorías. <button onClick={alReintentar}>Reintentar búsqueda</button>
      </p>
      <Mensaje error={arbol.error} cargando={arbol.cargando} />
      {arbol.datos && <ArbolCategorias nodos={arbol.datos.categorias} alElegir={setCategoria} />}
      {categoria && (
        <ProductosDeCategoria key={categoria.id} categoria={categoria} alAbrir={alAbrir} />
      )}
    </div>
  );
}

// Barra de categorías bajo el encabezado. El árbol lo sirve svc-catalogo (no OpenSearch), así que
// sigue visible aunque la búsqueda esté en modo degradado. Las hijas van después de su padre.
export function BarraCategorias({
  categorias,
  seleccionada,
  alElegir,
}: {
  categorias: NodoCategoria[];
  seleccionada: string | null;
  alElegir: (c: NodoCategoria | null) => void;
}) {
  return (
    <nav className="barra-categorias" aria-label="Categorías">
      <div className="contenedor chips">
        <button
          className="chip"
          aria-pressed={seleccionada === null}
          onClick={() => alElegir(null)}
        >
          Todo
        </button>
        {aplanar(categorias).map((c) => (
          <button
            key={c.id}
            className="chip"
            aria-pressed={seleccionada === c.id}
            onClick={() => alElegir(c)}
          >
            {c.nombre}
          </button>
        ))}
      </div>
    </nav>
  );
}

const aplanar = (nodos: NodoCategoria[]): NodoCategoria[] =>
  nodos.flatMap((n) => [n, ...aplanar(n.hijas)]);

// Nodo del árbol con ese id (la URL solo guarda el id de la categoría elegida)
export function buscarCategoria(nodos: NodoCategoria[], id: string): NodoCategoria | undefined {
  return aplanar(nodos).find((n) => n.id === id);
}

export function ArbolCategorias({
  nodos,
  alElegir,
}: {
  nodos: NodoCategoria[];
  alElegir: (c: NodoCategoria) => void;
}) {
  return (
    <ul className="arbol-categorias">
      {nodos.map((n) => (
        <li key={n.id}>
          <button onClick={() => alElegir(n)}>{n.nombre}</button>
          {n.hijas.length > 0 && <ArbolCategorias nodos={n.hijas} alElegir={alElegir} />}
        </li>
      ))}
    </ul>
  );
}

function ProductosDeCategoria({
  categoria,
  alAbrir,
}: {
  categoria: NodoCategoria;
  alAbrir: (id: string) => void;
}) {
  const { datos, error, cargando } = useConsulta(
    () => api.productosDeCategoria(categoria.id),
    [categoria.id],
  );
  return (
    <section>
      <h3>{categoria.nombre}</h3>
      <Mensaje error={error} cargando={cargando} />
      {datos && datos.items.length === 0 && (
        <p className="vacio">No hay productos en esta categoría.</p>
      )}
      <div className="grilla">
        {datos?.items.map((p) => (
          <TarjetaProducto key={p.productoId} producto={p} alAbrir={alAbrir} />
        ))}
      </div>
    </section>
  );
}
