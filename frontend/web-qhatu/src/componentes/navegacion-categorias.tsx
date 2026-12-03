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
}: {
  reintentarEn?: number;
  alReintentar: () => void;
  alAbrir: (id: string) => void;
}) {
  const arbol = useConsulta(() => api.categorias(), []);
  const [categoria, setCategoria] = useState<NodoCategoria | null>(null);
  return (
    <div className="degradada">
      <p className="mensaje">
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
      {datos && datos.items.length === 0 && <p>No hay productos en esta categoría.</p>}
      <div className="grilla">
        {datos?.items.map((p) => (
          <TarjetaProducto key={p.productoId} producto={p} alAbrir={alAbrir} />
        ))}
      </div>
    </section>
  );
}
