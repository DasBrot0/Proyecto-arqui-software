import { useState } from 'react';
import { PanelAsistente } from './paginas/asistente';
import { PaginaBusqueda, PaginaCarrito, PaginaFicha } from './paginas/paginas';
import { PaginaSubpedidosNuevos } from './paginas/subpedidos';
import './estilos.css';

type Vista =
  | { pagina: 'busqueda' }
  | { pagina: 'ficha'; productoId: string }
  | { pagina: 'carrito' }
  | { pagina: 'subpedidos' };

// Capas: paginas → componentes → servicios (clientes HTTP).
export default function App() {
  const [vista, setVista] = useState<Vista>({ pagina: 'busqueda' });
  return (
    <main>
      <header>
        <h1 onClick={() => setVista({ pagina: 'busqueda' })}>Qhatu</h1>
        <nav>
          <button onClick={() => setVista({ pagina: 'busqueda' })}>Buscar</button>
          <button onClick={() => setVista({ pagina: 'carrito' })}>Carrito</button>
          <button onClick={() => setVista({ pagina: 'subpedidos' })}>Subpedidos nuevos</button>
        </nav>
      </header>
      {vista.pagina === 'busqueda' && (
        <>
          {/* Si el asistente responde 503 (apagado en el Cyber Wow) el panel se oculta solo */}
          <PanelAsistente alAbrir={(productoId) => setVista({ pagina: 'ficha', productoId })} />
          <PaginaBusqueda alAbrir={(productoId) => setVista({ pagina: 'ficha', productoId })} />
        </>
      )}
      {vista.pagina === 'ficha' && (
        <PaginaFicha
          productoId={vista.productoId}
          alVolver={() => setVista({ pagina: 'busqueda' })}
          alAbrir={(productoId) => setVista({ pagina: 'ficha', productoId })}
        />
      )}
      {vista.pagina === 'subpedidos' && <PaginaSubpedidosNuevos />}
      {vista.pagina === 'carrito' && <PaginaCarrito />}
    </main>
  );
}
