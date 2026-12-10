import { useState } from 'react';
import { PaginaCobros } from './paginas/PaginaCobros';
import { PaginaDisputas } from './paginas/PaginaDisputas';
import { PaginaSeguridadDatos } from './paginas/PaginaSeguridadDatos';
import { PaginaWebhooks } from './paginas/PaginaWebhooks';
import './estilos.css';

// Capas: paginas → componentes → servicios (clientes HTTP).
const SECCIONES = {
  disputas: 'Disputas',
  cobros: 'Cobros',
  webhooks: 'Seguridad de webhooks',
  datos: 'Seguridad de datos',
} as const;
type Seccion = keyof typeof SECCIONES;

function seccionInicial(): Seccion {
  const hash = window.location.hash.slice(1);
  return hash in SECCIONES ? (hash as Seccion) : 'disputas';
}

export default function App() {
  const [seccion, setSeccion] = useState<Seccion>(seccionInicial);
  const ir = (s: Seccion) => {
    setSeccion(s);
    window.history.replaceState(null, '', `#${s}`);
  };
  return (
    <main className="app">
      <h1>Qhatu Back-office</h1>
      <nav className="pestanas" aria-label="Secciones">
        {(Object.keys(SECCIONES) as Seccion[]).map((s) => (
          <button
            key={s}
            className={s === seccion ? 'activa' : ''}
            aria-current={s === seccion ? 'page' : undefined}
            onClick={() => ir(s)}
          >
            {SECCIONES[s]}
          </button>
        ))}
      </nav>
      {seccion === 'disputas' && <PaginaDisputas />}
      {seccion === 'cobros' && <PaginaCobros />}
      {seccion === 'webhooks' && <PaginaWebhooks />}
      {seccion === 'datos' && <PaginaSeguridadDatos />}
    </main>
  );
}
