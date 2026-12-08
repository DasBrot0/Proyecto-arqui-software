import { useEffect, useState } from 'react';
import { useSondeo } from '../hooks/useSondeo';
import {
  apiPagos,
  ATAQUES,
  enviarWebhookFalso,
  referenciaDe,
  type CobroOperaciones,
  type TipoAtaque,
} from '../servicios/pagos';
import { Tarjeta } from './PaginaCobros';

const cargarRechazos = () => apiPagos.webhooksRechazados(30);
const cargarCobros = () => apiPagos.cobros(20);

const MOTIVOS: Record<string, string> = {
  firma_invalida: 'Firma inválida',
  fuera_de_ventana: 'Fuera de la ventana de 5 min',
};

interface Intento {
  id: number;
  tipo: TipoAtaque;
  referencia: string;
  status: number;
  motivo?: string;
  estadoAntes?: string;
  estadoDespues?: string;
}

export function PaginaWebhooks() {
  const rechazos = useSondeo(cargarRechazos);
  const cobros = useSondeo(cargarCobros);
  const [cobroId, setCobroId] = useState('');
  const [intentos, setIntentos] = useState<Intento[]>([]);
  const [enviando, setEnviando] = useState(false);

  const lista = cobros.datos?.items ?? [];
  useEffect(() => {
    if (cobroId || lista.length === 0) return;
    setCobroId((lista.find((c) => c.estado === 'pendiente') ?? lista[0]).cobroId);
  }, [lista, cobroId]);
  const objetivo = lista.find((c) => c.cobroId === cobroId);

  const atacar = async (tipo: TipoAtaque) => {
    if (!objetivo) return;
    setEnviando(true);
    const referencia = referenciaDe(objetivo);
    try {
      const r = await enviarWebhookFalso(tipo, referencia);
      const despues = (await apiPagos.cobros(20)).items.find(
        (c: CobroOperaciones) => c.cobroId === objetivo.cobroId,
      );
      setIntentos((xs) => [
        {
          id: Date.now(),
          tipo,
          referencia,
          status: r.status,
          motivo: r.cuerpo.motivo,
          estadoAntes: objetivo.estado,
          estadoDespues: despues?.estado,
        },
        ...xs.slice(0, 9),
      ]);
    } finally {
      setEnviando(false);
      rechazos.recargar();
      cobros.recargar();
    }
  };

  const totales = rechazos.datos?.totales;
  const aceptados = intentos.filter((i) => i.status < 400).length;

  return (
    <section>
      <h2>Seguridad de webhooks · ESC-PAG-06 (seguridad)</h2>
      <p className="ayuda">
        El endpoint <code>POST /v1/webhooks/pasarela</code> es público. Cada webhook debe traer la
        firma <code>x-signature</code> (HMAC-SHA256 con el secreto de la pasarela) y una marca de
        tiempo de menos de 5 min; si no, se responde <strong>401</strong> y se registra el intento.
        Aun con firma válida, el estado se confirma consultando a la pasarela.
      </p>

      <div className="simulador">
        <h3>Simular un ataque</h3>
        <label>
          Cobro objetivo{' '}
          <select value={cobroId} onChange={(e) => setCobroId(e.target.value)}>
            {lista.length === 0 && <option value="">(haz una compra en la web primero)</option>}
            {lista.map((c) => (
              <option key={c.cobroId} value={c.cobroId}>
                Pedido {c.pedidoId.slice(0, 8)} · S/ {c.monto} · {c.estado}
              </option>
            ))}
          </select>
        </label>
        {objetivo && (
          <p className="nota">
            El atacante envía{' '}
            <code>{`{"referencia":"${referenciaDe(objetivo)}","estado":"approved"}`}</code> para
            hacer pasar este pedido como pagado.
          </p>
        )}
        <div className="botones">
          {(Object.keys(ATAQUES) as TipoAtaque[]).map((tipo) => (
            <button
              key={tipo}
              disabled={!objetivo || enviando}
              onClick={() => atacar(tipo)}
              title={ATAQUES[tipo].detalle}
            >
              {ATAQUES[tipo].titulo}
            </button>
          ))}
        </div>

        {intentos.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Ataque</th>
                <th>Respuesta</th>
                <th>Motivo</th>
                <th>Estado del cobro</th>
              </tr>
            </thead>
            <tbody>
              {intentos.map((i) => (
                <tr key={i.id}>
                  <td>{ATAQUES[i.tipo].titulo}</td>
                  <td className={i.status === 401 ? 'ok' : 'mal'}>
                    {i.status} {i.status === 401 ? '✓ rechazado' : '✗'}
                  </td>
                  <td>{i.motivo ? (MOTIVOS[i.motivo] ?? i.motivo) : '—'}</td>
                  <td>
                    {i.estadoAntes} → {i.estadoDespues ?? '?'}{' '}
                    {i.estadoAntes === i.estadoDespues ? '(sin cambios ✓)' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {intentos.length > 0 && (
          <p className={aceptados === 0 ? 'ok' : 'mal'}>
            {intentos.length - aceptados} de {intentos.length} webhooks falsos rechazados en esta
            sesión.
          </p>
        )}
      </div>

      <h3>Intentos rechazados (registro)</h3>
      <div className="tarjetas">
        <Tarjeta valor={totales?.total ?? 0} etiqueta="Webhooks rechazados" tono="mal" />
        <Tarjeta valor={totales?.firma_invalida ?? 0} etiqueta="Firma inválida" />
        <Tarjeta valor={totales?.fuera_de_ventana ?? 0} etiqueta="Fuera de la ventana de 5 min" />
      </div>
      {rechazos.error && <p className="error">{rechazos.error}</p>}
      {rechazos.datos && rechazos.datos.items.length === 0 && <p>No hay intentos rechazados.</p>}
      {rechazos.datos && rechazos.datos.items.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Recibido</th>
              <th>Motivo</th>
              <th>Referencia que declaraba</th>
              <th>Origen (IP)</th>
            </tr>
          </thead>
          <tbody>
            {rechazos.datos.items.map((w, i) => (
              <tr key={`${w.recibidoEn}-${i}`}>
                <td>{new Date(w.recibidoEn).toLocaleTimeString('es-PE')}</td>
                <td>{MOTIVOS[w.motivo] ?? w.motivo}</td>
                <td className="mono">{w.referenciaDeclarada ?? '—'}</td>
                <td className="mono">{w.origen ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
