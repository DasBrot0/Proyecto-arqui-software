import { useState } from 'react';
import { PaginaBusqueda, PaginaCarrito, PaginaFicha } from './paginas/paginas';
import './estilos.css';

type Vista =
  { pagina: 'busqueda' } | { pagina: 'ficha'; productoId: string } | { pagina: 'carrito' };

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
        </nav>
      </header>
      {vista.pagina === 'busqueda' && (
        <PaginaBusqueda alAbrir={(productoId) => setVista({ pagina: 'ficha', productoId })} />
      )}
      {vista.pagina === 'ficha' && (
        <PaginaFicha
          productoId={vista.productoId}
          alVolver={() => setVista({ pagina: 'busqueda' })}
        />
      )}
      {vista.pagina === 'carrito' && <PaginaCarrito />}
    </main>
  );
}
