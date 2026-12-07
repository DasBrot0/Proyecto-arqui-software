import { useState, type CSSProperties, type FormEvent } from 'react';
import type { ProductoResumen } from '../servicios/api';

export function formatearPrecio(precio: number | string): string {
  return `S/ ${Number(precio).toFixed(2)}`;
}

export const TEXTO_ESTADO: Record<string, string> = {
  disponible: 'Disponible',
  agotado: 'Agotado',
  no_disponible: 'No disponible',
};

export function Mensaje({ error, cargando }: { error?: string | null; cargando?: boolean }) {
  if (cargando) {
    return (
      <p className="mensaje" role="status">
        Cargando…
      </p>
    );
  }
  if (error) {
    return (
      <p className="mensaje error" role="alert">
        {error}
      </p>
    );
  }
  return null;
}

export function CajaBusqueda({ alBuscar }: { alBuscar: (texto: string) => void }) {
  const [texto, setTexto] = useState('');
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    alBuscar(texto);
  };
  return (
    <form className="caja-busqueda" role="search" onSubmit={enviar}>
      <input
        aria-label="Buscar productos"
        placeholder="Busca chompas, cerámica, café…"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      <button type="submit" className="boton-primario">
        Buscar
      </button>
    </form>
  );
}

// Sin imágenes de producto: un bloque de color estable por categoría con la inicial del título.
function tono(categoriaId?: string | null): number {
  if (!categoriaId) return 24; // terracota
  let h = 0;
  for (const c of categoriaId) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(Math.round(h * 137.5)) % 360;
}

export function VisualProducto({
  titulo,
  categoriaId,
}: {
  titulo: string;
  categoriaId?: string | null;
}) {
  return (
    <div className="visual" style={{ '--tono': tono(categoriaId) } as CSSProperties} aria-hidden>
      {titulo.trim().charAt(0).toUpperCase()}
    </div>
  );
}

export function TarjetaProducto({
  producto,
  alAbrir,
}: {
  producto: ProductoResumen;
  alAbrir: (id: string) => void;
}) {
  return (
    <article className="tarjeta">
      <button className="tarjeta-principal" onClick={() => alAbrir(producto.productoId)}>
        <VisualProducto titulo={producto.titulo} categoriaId={producto.categoriaId} />
        <span className="tarjeta-titulo">{producto.titulo}</span>
        <span className="precio">{formatearPrecio(producto.precio)}</span>
        {producto.estado !== 'disponible' && (
          <span className="insignia">{TEXTO_ESTADO[producto.estado] ?? producto.estado}</span>
        )}
      </button>
    </article>
  );
}
