import { useCallback, useEffect, useState } from 'react';

// Rutas de la Web Qhatu en la URL (History API, sin dependencias): «Atrás» del navegador, F5 y los
// enlaces compartidos llevan a la misma vista. nginx (try_files … /index.html) y Vite sirven la SPA
// en cualquier ruta.
//   /?q=chompa&categoria=<id>&pagina=2   resultados (búsqueda, chip de categoría y página)
//   /producto/<id>                       ficha
//   /vendedor/<id>                       perfil público del vendedor
//   /carrito, /subpedidos
export type Ruta =
  | { vista: 'busqueda'; q: string; categoriaId: string | null; pagina: number }
  | { vista: 'ficha'; productoId: string }
  | { vista: 'vendedor'; vendedorId: string }
  | { vista: 'carrito' }
  | { vista: 'pedidos' }
  | { vista: 'subpedidos' };

export const INICIO: Ruta = { vista: 'busqueda', q: '', categoriaId: null, pagina: 1 };

export function leerRuta(url: { pathname: string; search: string }): Ruta {
  const partes = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (partes[0] === 'producto' && partes[1]) return { vista: 'ficha', productoId: partes[1] };
  if (partes[0] === 'vendedor' && partes[1]) return { vista: 'vendedor', vendedorId: partes[1] };
  if (partes[0] === 'pedidos') return { vista: 'pedidos' };
  if (partes[0] === 'carrito') return { vista: 'carrito' };
  if (partes[0] === 'subpedidos') return { vista: 'subpedidos' };
  const p = new URLSearchParams(url.search);
  const pagina = Math.floor(Number(p.get('pagina')));
  return {
    vista: 'busqueda',
    q: p.get('q') ?? '',
    categoriaId: p.get('categoria') || null,
    pagina: pagina > 1 ? pagina : 1,
  };
}

export function escribirRuta(r: Ruta): string {
  switch (r.vista) {
    case 'ficha':
      return `/producto/${encodeURIComponent(r.productoId)}`;
    case 'vendedor':
      return `/vendedor/${encodeURIComponent(r.vendedorId)}`;
    case 'pedidos':
      return '/pedidos';
    case 'carrito':
      return '/carrito';
    case 'subpedidos':
      return '/subpedidos';
    case 'busqueda': {
      const p = new URLSearchParams();
      if (r.categoriaId) p.set('categoria', r.categoriaId);
      if (r.q) p.set('q', r.q);
      if (r.pagina > 1) p.set('pagina', String(r.pagina));
      const consulta = p.toString();
      return consulta ? `/?${consulta}` : '/';
    }
  }
}

// Las entradas que agrega la app llevan esta marca: «Volver» usa history.back() solo si la entrada
// anterior es de la app (si se abrió un enlace directo, va a la ruta de respaldo).
const MARCA = { qhatu: true };

export function useRuta() {
  const [ruta, setRuta] = useState<Ruta>(() => leerRuta(window.location));

  useEffect(() => {
    const alCambiar = () => setRuta(leerRuta(window.location));
    window.addEventListener('popstate', alCambiar);
    return () => window.removeEventListener('popstate', alCambiar);
  }, []);

  const navegar = useCallback((destino: Ruta) => {
    const url = escribirRuta(destino);
    if (url !== window.location.pathname + window.location.search) {
      window.history.pushState(MARCA, '', url);
    }
    setRuta(leerRuta(new URL(url, window.location.origin)));
    window.scrollTo(0, 0);
  }, []);

  const volver = useCallback(
    (respaldo: Ruta = INICIO) => {
      if ((window.history.state as typeof MARCA | null)?.qhatu) window.history.back();
      else navegar(respaldo);
    },
    [navegar],
  );

  return { ruta, navegar, volver };
}
