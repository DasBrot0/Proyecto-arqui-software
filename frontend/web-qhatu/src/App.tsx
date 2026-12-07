import { useState } from 'react';
import { CajaBusqueda } from './componentes/componentes';
import { BarraCategorias } from './componentes/navegacion-categorias';
import { PanelAsistente } from './paginas/asistente';
import { PaginaBusqueda, PaginaCarrito, PaginaFicha } from './paginas/paginas';
import { PaginaSubpedidosNuevos } from './paginas/subpedidos';
import { PaginaVendedor } from './paginas/vendedor';
import type { NodoCategoria } from './servicios/api';
import './estilos.css';

type Vista =
  | { pagina: 'busqueda' }
  | { pagina: 'ficha'; productoId: string }
  | { pagina: 'carrito' }
  | { pagina: 'subpedidos' }
  // `volverA`: la vista desde la que se abrió el perfil (ficha o resultados)
  | { pagina: 'vendedor'; vendedorId: string; volverA: Vista };

// Capas: paginas → componentes → servicios (clientes HTTP).
export default function App() {
  const [vista, setVista] = useState<Vista>({ pagina: 'busqueda' });
  const [texto, setTexto] = useState('');
  const [categoria, setCategoria] = useState<NodoCategoria | null>(null);
  // Cambia al volver al inicio para vaciar la caja de búsqueda
  const [reinicios, setReinicios] = useState(0);
  // Cambia en cada búsqueda o clic en el logo: vuelve a consultar aunque el texto sea el mismo
  // (p. ej. clic en «Qhatu» con OpenSearch caído muestra el modo degradado, ESC-CAT-01)
  const [consultas, setConsultas] = useState(0);

  const abrir = (productoId: string) => setVista({ pagina: 'ficha', productoId });
  const verVendedor = (vendedorId: string) =>
    setVista((v) => ({ pagina: 'vendedor', vendedorId, volverA: v }));
  const inicio = () => {
    setTexto('');
    setCategoria(null);
    setReinicios((n) => n + 1);
    setConsultas((n) => n + 1);
    setVista({ pagina: 'busqueda' });
  };
  const actual = (pagina: Vista['pagina']) => (vista.pagina === pagina ? 'page' : undefined);

  return (
    <>
      <header className="encabezado">
        <div className="contenedor encabezado-interior">
          <button className="logo" onClick={inicio} aria-label="Qhatu, ir al inicio">
            Qhatu<small>marketplace</small>
          </button>
          <CajaBusqueda
            key={reinicios}
            alBuscar={(t) => {
              setTexto(t);
              setConsultas((n) => n + 1);
              setVista({ pagina: 'busqueda' });
            }}
          />
          <nav className="acciones" aria-label="Principal">
            <button
              aria-current={actual('carrito')}
              onClick={() => setVista({ pagina: 'carrito' })}
            >
              <span aria-hidden>🛒</span> Carrito
            </button>
            <button
              aria-current={actual('subpedidos')}
              onClick={() => setVista({ pagina: 'subpedidos' })}
            >
              Subpedidos<span className="opcional"> nuevos</span>
            </button>
          </nav>
        </div>
      </header>
      <BarraCategorias
        seleccionada={categoria?.id ?? null}
        alElegir={(c) => {
          setCategoria(c);
          setVista({ pagina: 'busqueda' });
        }}
      />
      <main className="contenedor">
        {vista.pagina === 'busqueda' && (
          <>
            {/* Si el asistente responde 503 (apagado en el Cyber Wow) el panel se oculta solo */}
            <PanelAsistente alAbrir={abrir} />
            <PaginaBusqueda
              key={`${consultas}-${categoria?.id ?? 'todo'}`}
              texto={texto}
              categoria={categoria}
              alAbrir={abrir}
              alVerVendedor={verVendedor}
            />
          </>
        )}
        {vista.pagina === 'ficha' && (
          <PaginaFicha
            productoId={vista.productoId}
            alVolver={() => setVista({ pagina: 'busqueda' })}
            alAbrir={abrir}
            alVerVendedor={verVendedor}
          />
        )}
        {vista.pagina === 'vendedor' && (
          <PaginaVendedor vendedorId={vista.vendedorId} alVolver={() => setVista(vista.volverA)} />
        )}
        {vista.pagina === 'subpedidos' && <PaginaSubpedidosNuevos />}
        {vista.pagina === 'carrito' && <PaginaCarrito />}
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
