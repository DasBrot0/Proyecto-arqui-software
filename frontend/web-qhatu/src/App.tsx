import { useState } from 'react';
import { CajaBusqueda } from './componentes/componentes';
import { BarraCategorias, buscarCategoria } from './componentes/navegacion-categorias';
import { useConsulta } from './hooks/useConsulta';
import { INICIO, useRuta, type Ruta } from './hooks/useRuta';
import { PanelAsistente } from './paginas/asistente';
import { PaginaBusqueda, PaginaCarrito, PaginaFicha } from './paginas/paginas';
import { PaginaPedidos } from './paginas/pedidos';
import { PaginaSubpedidosNuevos } from './paginas/subpedidos';
import { PaginaVendedor } from './paginas/vendedor';
import { api } from './servicios/api';
import './estilos.css';

// Capas: paginas → componentes → servicios (clientes HTTP). La vista actual vive en la URL
// (hooks/useRuta.ts), así «Atrás» del navegador vuelve a la categoría o página anterior.
export default function App() {
  const { ruta, navegar, volver } = useRuta();
  // Árbol de categorías (svc-catalogo, sin OpenSearch): chips y nombre de la categoría elegida
  const arbol = useConsulta(() => api.categorias(), []);
  // Cambia en cada búsqueda o clic en el logo: vuelve a consultar aunque la URL no cambie
  // (p. ej. clic en «Qhatu» con OpenSearch caído muestra el modo degradado, ESC-CAT-01)
  const [consultas, setConsultas] = useState(0);

  const busqueda = ruta.vista === 'busqueda' ? ruta : null;
  const categoria = busqueda?.categoriaId
    ? (buscarCategoria(arbol.datos?.categorias ?? [], busqueda.categoriaId) ?? {
        id: busqueda.categoriaId,
        nombre: 'Categoría',
        hijas: [],
      })
    : null;

  const abrir = (productoId: string) => navegar({ vista: 'ficha', productoId });
  const verVendedor = (vendedorId: string) => navegar({ vista: 'vendedor', vendedorId });
  const buscar = (destino: Ruta) => {
    setConsultas((n) => n + 1);
    navegar(destino);
  };
  const actual = (vista: Ruta['vista']) => (ruta.vista === vista ? 'page' : undefined);

  return (
    <>
      <header className="encabezado">
        <div className="contenedor encabezado-interior">
          <button className="logo" onClick={() => buscar(INICIO)} aria-label="Qhatu, ir al inicio">
            Qhatu<small>marketplace</small>
          </button>
          <CajaBusqueda
            // Muestra el texto de la URL: se vacía al ir al inicio y se repone con «Atrás»
            key={busqueda?.q ?? ''}
            inicial={busqueda?.q ?? ''}
            alBuscar={(q) =>
              buscar({
                vista: 'busqueda',
                q,
                categoriaId: busqueda?.categoriaId ?? null,
                pagina: 1,
              })
            }
          />
          <nav className="acciones" aria-label="Principal">
            <button aria-current={actual('pedidos')} onClick={() => navegar({ vista: 'pedidos' })}>
              Mis pedidos
            </button>
            <button aria-current={actual('carrito')} onClick={() => navegar({ vista: 'carrito' })}>
              <span aria-hidden>🛒</span> Carrito
            </button>
            <button
              aria-current={actual('subpedidos')}
              onClick={() => navegar({ vista: 'subpedidos' })}
            >
              Subpedidos<span className="opcional"> nuevos</span>
            </button>
          </nav>
        </div>
      </header>
      <BarraCategorias
        categorias={arbol.datos?.categorias ?? []}
        seleccionada={categoria?.id ?? null}
        alElegir={(c) =>
          navegar({
            vista: 'busqueda',
            q: busqueda?.q ?? '',
            categoriaId: c?.id ?? null,
            pagina: 1,
          })
        }
      />
      <main className="contenedor">
        {busqueda && (
          <>
            {/* Con ASISTENTE_HABILITADO=false (GET /v1/asistente/estado) el panel no aparece */}
            <PanelAsistente alAbrir={abrir} />
            <PaginaBusqueda
              key={`${consultas}-${busqueda.q}-${busqueda.categoriaId ?? 'todo'}-${busqueda.pagina}`}
              texto={busqueda.q}
              categoria={categoria}
              pagina={busqueda.pagina}
              alCambiarPagina={(pagina) => navegar({ ...busqueda, pagina })}
              // «¿Quisiste decir…?»: busca el texto corregido en la misma categoría
              alBuscar={(q) => buscar({ ...busqueda, q, pagina: 1 })}
              alAbrir={abrir}
              alVerVendedor={verVendedor}
            />
          </>
        )}
        {ruta.vista === 'ficha' && (
          <PaginaFicha
            key={ruta.productoId}
            productoId={ruta.productoId}
            alVolver={() => volver()}
            alAbrir={abrir}
            alVerVendedor={verVendedor}
          />
        )}
        {ruta.vista === 'vendedor' && (
          <PaginaVendedor
            key={ruta.vendedorId}
            vendedorId={ruta.vendedorId}
            alVolver={() => volver()}
          />
        )}
        {ruta.vista === 'subpedidos' && <PaginaSubpedidosNuevos />}
        {ruta.vista === 'pedidos' && <PaginaPedidos />}
        {ruta.vista === 'carrito' && <PaginaCarrito />}
      </main>
      <footer className="pie">
        <div className="contenedor">
          <span>Qhatu · marketplace con pago protegido</span>
          <span>Productos de vendedores verificados de todo el Perú</span>
        </div>
      </footer>
    </>
  );
}
