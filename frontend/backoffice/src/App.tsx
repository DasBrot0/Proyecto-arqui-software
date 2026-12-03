import { PaginaDisputas } from './paginas/PaginaDisputas';

// Capas: paginas → componentes → servicios (clientes HTTP).
export default function App() {
  return (
    <main style={{ maxWidth: 1100, margin: '0 auto', padding: 16, fontFamily: 'system-ui' }}>
      <h1>Qhatu Back-office</h1>
      <PaginaDisputas />
    </main>
  );
}
