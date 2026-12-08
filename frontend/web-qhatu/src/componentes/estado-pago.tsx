import { useEffect, useRef, useState } from 'react';
import { api, type EstadoPago, type PagoDelPedido } from '../servicios/api';
import { formatearPrecio } from './componentes';

export const INTERVALO_CONSULTA_MS = 3_000;
export const TIEMPO_MAXIMO_CONSULTA_MS = 5 * 60_000;

const FINALES: EstadoPago[] = ['confirmado', 'rechazado', 'cancelado'];
export const esFinal = (estado: EstadoPago | 'enviando') =>
  estado !== 'enviando' && FINALES.includes(estado);

const TEXTOS: Record<EstadoPago | 'enviando', { titulo: string; detalle: string }> = {
  enviando: {
    titulo: 'Enviando tu pago…',
    detalle: 'Estamos registrando tu pedido y enviando el cobro a la pasarela.',
  },
  procesando: {
    titulo: 'Procesando tu pago',
    detalle: 'La pasarela está procesando el cobro. Suele tardar unos segundos.',
  },
  en_verificacion: {
    titulo: 'Pago en verificación',
    detalle:
      'La pasarela está tardando en responder. Estamos consultando el resultado sin volver a cobrarte.',
  },
  revision_manual: {
    titulo: 'Tu pago está en revisión',
    detalle:
      'La pasarela no confirmó el resultado a tiempo. Nuestro equipo lo está revisando y no se te cobrará dos veces.',
  },
  confirmado: {
    titulo: 'Pago confirmado',
    detalle: 'Recibimos tu pago. El dinero queda protegido hasta que confirmes la entrega.',
  },
  rechazado: {
    titulo: 'Pago rechazado',
    detalle: 'La pasarela rechazó el cobro y no se te cobró nada. Puedes intentar con otro medio.',
  },
  cancelado: {
    titulo: 'Pago cancelado',
    detalle: 'El pedido se canceló antes de cobrarse. No se te cobró nada.',
  },
};

function pasoDe(estado: EstadoPago | 'enviando'): number {
  if (estado === 'enviando' || estado === 'procesando') return 1;
  if (estado === 'en_verificacion' || estado === 'revision_manual') return 2;
  return 3;
}

const PASOS = ['Pago enviado', 'Verificación con la pasarela', 'Resultado'];

export function EstadoDelPago({
  pedidoId,
  enviadoEn,
  alCambiar,
  alReintentar,
}: {
  pedidoId: string | null;
  enviadoEn: number;
  alCambiar?: (estado: EstadoPago | 'enviando') => void;
  alReintentar?: () => void;
}) {
  const [pago, setPago] = useState<PagoDelPedido | null>(null);
  const [consultas, setConsultas] = useState(0);
  const [sinConexion, setSinConexion] = useState(false);
  const [vencido, setVencido] = useState(false);
  const [ultima, setUltima] = useState<number | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  const [visibleEnMs, setVisibleEnMs] = useState<number | null>(null);
  const inicio = useRef(Date.now());

  const estado: EstadoPago | 'enviando' = pago?.estado ?? 'enviando';

  useEffect(() => {
    alCambiar?.(estado);
  }, [estado, alCambiar]);

  useEffect(() => {
    if (!pedidoId) return;
    let activo = true;
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const consultar = async () => {
      try {
        const r = await api.estadoPago(pedidoId);
        if (!activo) return;
        setPago(r);
        setVisibleEnMs((v) => v ?? Math.round(performance.now() - enviadoEn));
        setSinConexion(false);
        setUltima(Date.now());
        setConsultas((n) => n + 1);
        if (esFinal(r.estado)) return;
      } catch {
        if (!activo) return;
        setSinConexion(true);
      }
      if (Date.now() - inicio.current >= TIEMPO_MAXIMO_CONSULTA_MS) {
        setVencido(true);
        return;
      }
      temporizador = setTimeout(consultar, INTERVALO_CONSULTA_MS);
    };
    void consultar();
    return () => {
      activo = false;
      clearTimeout(temporizador);
    };
  }, [pedidoId, enviadoEn]);

  useEffect(() => {
    if (esFinal(estado)) return;
    const t = setInterval(() => setAhora(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [estado]);

  const paso = pasoDe(estado);
  const final = esFinal(estado);
  const texto = TEXTOS[estado];
  const tono =
    estado === 'confirmado'
      ? 'exito'
      : estado === 'rechazado' || estado === 'cancelado'
        ? 'error'
        : 'espera';

  return (
    <section className={`estado-pago estado-pago--${tono}`} aria-live="polite">
      <ol className="pasos-pago" aria-label="Avance del pago">
        {PASOS.map((nombre, i) => {
          const n = i + 1;
          const clase = n < paso || (n === paso && final) ? 'hecho' : n === paso ? 'actual' : '';
          return (
            <li key={nombre} className={clase} aria-current={n === paso ? 'step' : undefined}>
              <span className="paso-numero">{n < paso || (n === paso && final) ? '✓' : n}</span>
              {nombre}
            </li>
          );
        })}
      </ol>

      <div className="estado-pago-cuerpo">
        {!final && <span className="girador" aria-hidden="true" />}
        <div>
          <h2>{texto.titulo}</h2>
          <p>{texto.detalle}</p>
          {pago && (
            <p className="estado-pago-monto">
              {formatearPrecio(pago.monto)} · Pedido {pago.pedidoId.slice(0, 8)}
            </p>
          )}
          {estado === 'rechazado' && pago?.motivoRechazo && (
            <p className="nota">Motivo: {pago.motivoRechazo}</p>
          )}
        </div>
      </div>

      {!final && (
        <p className="aviso-no-pagar" role="alert">
          <strong>No vuelvas a pagar ni cierres esta página.</strong> Tu pago ya se envió una sola
          vez; si la pasarela tarda, lo verificamos sin cobrarte de nuevo.
        </p>
      )}

      {vencido && !final && (
        <p className="nota">
          Seguimos verificando tu pago. Te avisaremos el resultado por correo y WhatsApp.
        </p>
      )}

      {estado === 'rechazado' && alReintentar && (
        <button className="boton-primario" onClick={alReintentar}>
          Intentar con otro medio
        </button>
      )}

      <p className="estado-pago-medicion">
        {visibleEnMs === null
          ? 'Esperando el primer estado del servidor…'
          : `Primer estado del servidor ${(visibleEnMs / 1000).toFixed(1)} s después de pagar`}
        {!final && ` · se actualiza cada ${INTERVALO_CONSULTA_MS / 1000} s`}
        {ultima && ` · última consulta hace ${Math.max(0, Math.round((ahora - ultima) / 1000))} s`}
        {` · ${consultas} ${consultas === 1 ? 'consulta' : 'consultas'}`}
        {sinConexion && ' · sin conexión, reintentando…'}
      </p>
    </section>
  );
}
