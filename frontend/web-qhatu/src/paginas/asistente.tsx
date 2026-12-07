import { useState, type FormEvent } from 'react';
import { formatearPrecio, Mensaje, VisualProducto } from '../componentes/componentes';
import { useConsulta } from '../hooks/useConsulta';
import { api, ErrorApi, type RespuestaAsistente } from '../servicios/api';

// Panel «Asistente de compra» (8.4, ADR-ASI-01). Al cargar se consulta GET /v1/asistente/estado:
// con ASISTENTE_HABILITADO=false (o si el servicio no responde) el panel no aparece. Si una
// consulta responde 503 (apagado o sin modelo) también desaparece. La búsqueda sigue igual
// (ESC-ASI-05).
export function PanelAsistente({ alAbrir }: { alAbrir: (id: string) => void }) {
  const estado = useConsulta(() => api.estadoAsistente(), []);
  const [mensaje, setMensaje] = useState('');
  const [respuesta, setRespuesta] = useState<RespuestaAsistente | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [oculto, setOculto] = useState(false);

  // Mientras se consulta el estado tampoco se muestra, para que no aparezca y desaparezca
  if (oculto || !estado.datos?.habilitado) return null;

  const consultar = async (e: FormEvent) => {
    e.preventDefault();
    if (!mensaje.trim()) return;
    setCargando(true);
    setError(null);
    try {
      setRespuesta(await api.consultarAsistente(mensaje.trim()));
    } catch (err) {
      // 503 (apagado o sin modelo) o 502 (servicio caído): el panel se oculta
      if (err instanceof ErrorApi && (err.estado === 502 || err.estado === 503)) {
        setOculto(true);
        return;
      }
      setError(
        err instanceof ErrorApi && err.estado === 429
          ? 'Hiciste muchas consultas seguidas; espera un minuto.'
          : err instanceof ErrorApi && err.estado === 504
            ? 'El asistente tardó demasiado; inténtalo de nuevo.'
            : (err as Error).message,
      );
    } finally {
      setCargando(false);
    }
  };

  return (
    <section className="asistente" aria-labelledby="titulo-asistente">
      <div className="asistente-encabezado">
        <span className="asistente-icono" aria-hidden>
          ✨
        </span>
        <div>
          <h2 id="titulo-asistente">Asistente de compra</h2>
          <p>Cuéntale qué buscas y te recomienda productos.</p>
        </div>
      </div>
      <form className="caja-busqueda" onSubmit={consultar}>
        <input
          aria-label="Pregunta al asistente"
          placeholder="Ej.: algo para regalar a un ciclista, menos de S/ 200"
          maxLength={500}
          value={mensaje}
          onChange={(e) => setMensaje(e.target.value)}
        />
        <button type="submit" className="boton-primario" disabled={cargando}>
          Preguntar
        </button>
      </form>
      <Mensaje error={error} cargando={cargando} />
      {respuesta && (
        <div className="asistente-respuesta">
          <p>{respuesta.respuesta}</p>
          <div className="recomendaciones">
            {respuesta.productos.map((p) => (
              <TarjetaRecomendada key={p.productoId} {...p} alAbrir={alAbrir} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

// El precio y el título se leen de la ficha vigente, no del texto del modelo
function TarjetaRecomendada({
  productoId,
  motivo,
  alAbrir,
}: {
  productoId: string;
  motivo: string;
  alAbrir: (id: string) => void;
}) {
  const { datos } = useConsulta(() => api.ficha(productoId), [productoId]);
  if (!datos) return null;
  return (
    <button className="tarjeta-recomendada" onClick={() => alAbrir(productoId)}>
      <VisualProducto titulo={datos.titulo} categoriaId={datos.categoriaId} />
      <span>
        <strong>{datos.titulo}</strong>
        <span className="precio">{formatearPrecio(datos.precio)}</span>
        <small>{motivo}</small>
      </span>
    </button>
  );
}
