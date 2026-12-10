import { useEffect, useState } from 'react';
import type { ResultadoBusqueda } from '../servicios/api';

// Retroalimentación de la degradación en cascada de la búsqueda (ESC-CAT-01;
// docs/busqueda/README.md). svc-busqueda dice en `modo` qué nivel respondió:
// completo (sin aviso) → cache (copia reciente) → basico (PostgreSQL) → 503 (categorías, aparte).

// Hace cuánto se guardó la copia, en palabras
function antiguedad(copiaDe: string | undefined, ahora = Date.now()): string {
  if (!copiaDe) return 'hace unos minutos';
  const minutos = Math.max(0, Math.round((ahora - new Date(copiaDe).getTime()) / 60_000));
  if (minutos < 1) return 'hace menos de un minuto';
  return minutos === 1 ? 'hace 1 minuto' : `hace ${minutos} minutos`;
}

export function AvisoModoBusqueda({
  datos,
  recuperada,
  alVerCompleta,
}: {
  datos: ResultadoBusqueda;
  recuperada: boolean;
  alVerCompleta: () => void;
}) {
  if (!datos.modo || datos.modo === 'completo') return null;
  if (recuperada) {
    return (
      <div className="aviso-busqueda aviso-busqueda--recuperada" role="status">
        <p>
          <strong>La búsqueda completa volvió.</strong> Puedes ver los resultados con la búsqueda
          normal.
        </p>
        <button className="boton-primario" onClick={alVerCompleta}>
          Ver resultados completos
        </button>
      </div>
    );
  }
  const cache = datos.modo === 'cache';
  return (
    <div className={`aviso-busqueda aviso-busqueda--${datos.modo}`} role="status">
      <p className="aviso-busqueda-titulo">
        <span className="aviso-busqueda-icono" aria-hidden>
          {cache ? '🕘' : '⚠'}
        </span>
        <strong>{cache ? 'Resultados guardados' : 'Búsqueda básica'}</strong>
      </p>
      <p>
        {cache ? (
          <>
            La búsqueda tiene problemas en este momento, así que te mostramos los resultados de esta
            misma búsqueda guardados {antiguedad(datos.copiaDe)}. El precio y el stock se confirman
            al pagar.
          </>
        ) : (
          <>
            La búsqueda tiene problemas en este momento, así que usamos una búsqueda más simple:
            puede tardar más, solo encuentra las palabras escritas tal cual (no corrige errores de
            tipeo) y el orden por relevancia es aproximado.
          </>
        )}
      </p>
      <p className="aviso-busqueda-pie">
        <span className="girando" aria-hidden />
        Volveremos a probar la búsqueda completa automáticamente
        {datos.reintentarEn ? ` cada ${datos.reintentarEn} s` : ''}.
      </p>
    </div>
  );
}

// Mientras la respuesta venga de un nivel degradado, vuelve a consultar en segundo plano cada
// `reintentarEn` segundos (lo que tarda el interruptor en dejar pasar una prueba). Cuando la
// búsqueda completa responde, avisa; no cambia la grilla por sorpresa: el comprador decide.
export function useRecuperacionBusqueda(
  datos: ResultadoBusqueda | null,
  consultar: () => Promise<ResultadoBusqueda>,
): boolean {
  const [recuperada, setRecuperada] = useState(false);
  const degradada = Boolean(datos?.modo && datos.modo !== 'completo');
  const espera = (datos?.reintentarEn ?? 30) * 1000;
  useEffect(() => {
    setRecuperada(false);
    if (!degradada) return;
    let activo = true;
    const id = setInterval(() => {
      consultar()
        .then((r) => {
          if (activo && r.modo === 'completo') {
            setRecuperada(true);
            clearInterval(id);
          }
        })
        .catch(() => undefined); // sigue degradada: se prueba en el próximo intervalo
    }, espera);
    return () => {
      activo = false;
      clearInterval(id);
    };
    // `consultar` cambia en cada render; la consulta ya está fijada por `datos`
  }, [datos, degradada, espera]);
  return recuperada;
}

// true si `cargando` lleva más de `ms`: la búsqueda completa no respondió a tiempo y el servidor
// está probando las alternativas
export function useDemora(cargando: boolean, ms = 1200): boolean {
  const [demorada, setDemorada] = useState(false);
  useEffect(() => {
    if (!cargando) {
      setDemorada(false);
      return;
    }
    const id = setTimeout(() => setDemorada(true), ms);
    return () => clearTimeout(id);
  }, [cargando, ms]);
  return demorada;
}

export function CargandoBusqueda({ demorada }: { demorada: boolean }) {
  return (
    <p className="mensaje cargando-busqueda" role="status">
      <span className="girando" aria-hidden />
      {demorada
        ? 'La búsqueda está tardando más de lo normal. Si no responde, usaremos una alternativa más simple…'
        : 'Buscando…'}
    </p>
  );
}

// «¿Quisiste decir…?» (suggester de OpenSearch)
export function QuisisteDecir({
  sugerencia,
  alElegir,
}: {
  sugerencia: string;
  alElegir: (texto: string) => void;
}) {
  return (
    <p className="quisiste-decir">
      ¿Quisiste decir{' '}
      <button className="enlace" onClick={() => alElegir(sugerencia)}>
        <strong>{sugerencia}</strong>
      </button>
      ?
    </p>
  );
}
