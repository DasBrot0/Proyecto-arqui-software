import { useState, type FormEvent } from 'react';
import { formatearPrecio, Mensaje } from '../componentes/componentes';
import { useConsulta } from '../hooks/useConsulta';
import { api, ErrorApi, type RespuestaAsistente } from '../servicios/api';

// Panel «Asistente de compra» (8.4, ADR-ASI-01). Si el asistente responde 503 (apagado o sin
// modelo) el panel desaparece y la búsqueda normal sigue igual (ESC-ASI-05).
export function PanelAsistente({ alAbrir }: { alAbrir: (id: string) => void }) {
  const [mensaje, setMensaje] = useState('');
  const [respuesta, setRespuesta] = useState<RespuestaAsistente | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [oculto, setOculto] = useState(false);

  if (oculto) return null;

  const consultar = async (e: FormEvent) => {
    e.preventDefault();
    if (!mensaje.trim()) return;
    setCargando(true);
    setError(null);
    try {
      setRespuesta(await api.consultarAsistente(mensaje.trim()));
    } catch (err) {
      if (err instanceof ErrorApi && err.estado === 503) {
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
    <section className="asistente">
      <h2>Asistente de compra</h2>
      <form className="caja-busqueda" onSubmit={consultar}>
        <input
          aria-label="Pregunta al asistente"
          placeholder="Ej.: algo para regalar a un ciclista, menos de S/ 200"
          maxLength={500}
          value={mensaje}
          onChange={(e) => setMensaje(e.target.value)}
        />
        <button type="submit" disabled={cargando}>
          Preguntar
        </button>
      </form>
      <Mensaje error={error} cargando={cargando} />
      {respuesta && (
        <>
          <p>{respuesta.respuesta}</p>
          <div className="grilla">
            {respuesta.productos.map((p) => (
              <TarjetaRecomendada key={p.productoId} {...p} alAbrir={alAbrir} />
            ))}
          </div>
        </>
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
    <button className="tarjeta" onClick={() => alAbrir(productoId)}>
      <strong>{datos.titulo}</strong>
      <span>{formatearPrecio(datos.precio)}</span>
      <small>{motivo}</small>
    </button>
  );
}
