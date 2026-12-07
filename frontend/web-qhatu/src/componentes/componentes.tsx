import { useState, type CSSProperties, type FormEvent } from 'react';
import { useConsulta } from '../hooks/useConsulta';
import { api, ErrorApi, type ProductoResumen } from '../servicios/api';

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

export function CajaBusqueda({
  alBuscar,
  inicial = '',
}: {
  alBuscar: (texto: string) => void;
  inicial?: string;
}) {
  const [texto, setTexto] = useState(inicial);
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
  alVerVendedor,
}: {
  producto: ProductoResumen;
  alAbrir: (id: string) => void;
  alVerVendedor?: (vendedorId: string) => void;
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
      {alVerVendedor && producto.vendedorId && (
        <VendidoPor vendedorId={producto.vendedorId} alVerVendedor={alVerVendedor} />
      )}
    </article>
  );
}

export function Estrellas({ valor }: { valor: number }) {
  const llenas = Math.round(valor);
  return (
    <span className="estrellas" role="img" aria-label={`${valor} de 5 estrellas`}>
      {'★'.repeat(llenas)}
      {'☆'.repeat(5 - llenas)}
    </span>
  );
}

export function Reputacion({ promedio, cantidad }: { promedio: number; cantidad: number }) {
  if (!cantidad) return <span className="reputacion">Sin reseñas todavía</span>;
  return (
    <span className="reputacion">
      <Estrellas valor={promedio} /> {promedio.toFixed(1)} · {cantidad}{' '}
      {cantidad === 1 ? 'reseña' : 'reseñas'}
    </span>
  );
}

export function InsigniaVerificado() {
  return <span className="verificado">✓ Verificado</span>;
}

// «Vendido por …» con el perfil público de svc-vendedores. En la tarjeta solo aparece si el perfil
// existe; en la ficha (completo) un 404 se muestra como «Vendedor sin perfil público».
export function VendidoPor({
  vendedorId,
  alVerVendedor,
  completo = false,
}: {
  vendedorId: string;
  alVerVendedor: (vendedorId: string) => void;
  completo?: boolean;
}) {
  const { datos, falla } = useConsulta(() => api.perfilVendedor(vendedorId), [vendedorId]);
  if (!completo) {
    return datos ? (
      <button className="enlace tarjeta-vendedor" onClick={() => alVerVendedor(vendedorId)}>
        Vendido por {datos.nombre}
      </button>
    ) : null;
  }
  return (
    <div className="vendido-por">
      <span className="etiqueta">Vendido por</span>
      {datos ? (
        <>
          <span className="nombre-vendedor">
            <button className="enlace" onClick={() => alVerVendedor(vendedorId)}>
              {datos.nombre}
            </button>
            {datos.estado === 'VERIFICADO' && <InsigniaVerificado />}
          </span>
          <Reputacion {...datos.reputacion} />
        </>
      ) : falla instanceof ErrorApi && falla.estado === 404 ? (
        <span>Vendedor sin perfil público</span>
      ) : (
        <Mensaje
          error={falla && 'Información del vendedor no disponible por ahora'}
          cargando={!falla}
        />
      )}
    </div>
  );
}
