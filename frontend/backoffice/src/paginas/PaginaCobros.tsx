import { apiPagos, type CobroOperaciones } from '../servicios/pagos';
import { useSondeo } from '../hooks/useSondeo';

const cargarCobros = () => apiPagos.cobros(20);

const hora = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('es-PE') : '—');

function segundosHastaFinal(c: CobroOperaciones): string {
  if (!c.confirmadoEn) return '—';
  return `${Math.round((Date.parse(c.confirmadoEn) - Date.parse(c.creadoEn)) / 1000)} s`;
}

const ETIQUETAS: Record<string, string> = {
  procesando: 'Procesando',
  en_verificacion: 'En verificación',
  revision_manual: 'Revisión manual',
  confirmado: 'Confirmado',
  rechazado: 'Rechazado',
  cancelado: 'Cancelado',
};

export function PaginaCobros() {
  const { datos, error } = useSondeo(cargarCobros);
  const cobros = datos?.items ?? [];
  const duplicados = cobros.filter((c) => c.cargosEnviados > 1).length;
  const sinRespuesta = cobros.filter((c) => c.sinRespuestaEn).length;
  const enVerificacion = cobros.filter((c) => c.estadoPantalla === 'en_verificacion').length;
  const revision = cobros.filter((c) => c.revisionManualDesde).length;

  return (
    <section>
      <h2>Cobros · ESC-PAG-01 (disponibilidad)</h2>
      <p className="ayuda">
        Si la pasarela no responde al cargo en 10 s, el cobro queda <em>en verificación</em> y se
        consulta su estado cada 30 s <strong>sin volver a enviar el cargo</strong>. A los 5 min sin
        respuesta pasa a revisión manual. Medida: 0 cobros duplicados.
      </p>

      <div className="tarjetas">
        <Tarjeta valor={cobros.length} etiqueta="Cobros recientes" />
        <Tarjeta
          valor={duplicados}
          etiqueta="Cobros con cargo duplicado"
          tono={duplicados === 0 ? 'ok' : 'mal'}
        />
        <Tarjeta valor={sinRespuesta} etiqueta="Pasarela sin respuesta" tono="aviso" />
        <Tarjeta valor={enVerificacion} etiqueta="En verificación ahora" tono="aviso" />
        <Tarjeta
          valor={revision}
          etiqueta="En revisión manual"
          tono={revision ? 'mal' : undefined}
        />
      </div>

      {error && <p className="error">{error}</p>}
      {!error && datos && cobros.length === 0 && (
        <p>Aún no hay cobros. Haz una compra en la web.</p>
      )}

      {cobros.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Creado</th>
              <th>Pedido</th>
              <th>Monto</th>
              <th>Estado</th>
              <th title="Veces que se envió el cargo a la pasarela">Cargos enviados</th>
              <th title="Consultas de estado (solo lectura)">Consultas de estado</th>
              <th>Pasarela sin respuesta</th>
              <th>Hasta el resultado</th>
            </tr>
          </thead>
          <tbody>
            {cobros.map((c) => (
              <tr key={c.cobroId}>
                <td>{hora(c.creadoEn)}</td>
                <td className="mono">{c.pedidoId.slice(0, 8)}</td>
                <td>S/ {c.monto}</td>
                <td>
                  <span className={`insignia insignia--${c.estadoPantalla}`}>
                    {ETIQUETAS[c.estadoPantalla] ?? c.estadoPantalla}
                  </span>
                  {c.motivoRechazo && <div className="nota">{c.motivoRechazo}</div>}
                </td>
                <td className={c.cargosEnviados > 1 ? 'mal' : 'ok'}>
                  {c.cargosEnviados} {c.cargosEnviados === 1 ? '✓' : ''}
                </td>
                <td>{c.consultasEstado}</td>
                <td>{hora(c.sinRespuestaEn)}</td>
                <td>{segundosHastaFinal(c)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function Tarjeta({
  valor,
  etiqueta,
  tono,
}: {
  valor: number | string;
  etiqueta: string;
  tono?: 'ok' | 'mal' | 'aviso';
}) {
  return (
    <div className={`tarjeta ${tono ? `tarjeta--${tono}` : ''}`}>
      <strong>{valor}</strong>
      <span>{etiqueta}</span>
    </div>
  );
}
