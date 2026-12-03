import { useState, type FormEvent } from 'react';
import type { ProductoResumen } from '../servicios/api';

export function formatearPrecio(precio: number | string): string {
  return `S/ ${Number(precio).toFixed(2)}`;
}

export function Mensaje({ error, cargando }: { error?: string | null; cargando?: boolean }) {
  if (cargando) return <p className="mensaje">Cargando…</p>;
  if (error) return <p className="mensaje error">{error}</p>;
  return null;
}

export function CajaBusqueda({ alBuscar }: { alBuscar: (texto: string) => void }) {
  const [texto, setTexto] = useState('');
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    alBuscar(texto);
  };
  return (
    <form className="caja-busqueda" onSubmit={enviar}>
      <input
        aria-label="Buscar productos"
        placeholder="Busca chompas, cerámica, café…"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      <button type="submit">Buscar</button>
    </form>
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
    <button className="tarjeta" onClick={() => alAbrir(producto.productoId)}>
      <strong>{producto.titulo}</strong>
      <span>{formatearPrecio(producto.precio)}</span>
      {producto.estado !== 'disponible' && <em>{producto.estado}</em>}
    </button>
  );
}
