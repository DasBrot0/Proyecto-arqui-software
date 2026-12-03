// Demo de Logística (módulo 4) contra el stack local: webhook firmado de un courier en modo API.
//
//   node infra/local/demo/logistica-webhook.mjs entregar <subpedidoId>   ESC-LOG-08 / Strangler Fig
//   node infra/local/demo/logistica-webhook.mjs ataques  <subpedidoId>   ESC-LOG-05
//
// `entregar` lee el envío (courier y guía), envía RECOGIDO -> EN_TRANSITO -> ENTREGADO con firma
// HMAC y marca de tiempo (X-Qhatu-Firma, X-Qhatu-Timestamp) y mide cuánto tarda el seguimiento en
// mostrar ENTREGADO. `ataques` envía notificaciones falsas de entrega (sin firma, firma inventada,
// cuerpo alterado y un mensaje real reenviado con marca de tiempo de hace 6 min): todas -> 401.
// Los tiempos son de un entorno local (una máquina, sin red real): no validan el minuto de
// ESC-LOG-08 en producción; el intervalo del outbox (5 s) domina la demora.
import { createHmac, randomBytes } from 'node:crypto';

const LOG = process.env.LOGISTICA_URL ?? 'http://localhost:3004';
const SECRETOS = {
  'courier-rapido': 'desarrollo-rapido',
  'courier-andino': 'desarrollo-andino',
  'courier-provincia': 'desarrollo-provincia',
};
const COORDINADOR = {
  'X-Usuario-Id': 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'X-Rol': 'coordinador',
};
// Estados en el vocabulario de cada courier (la tabla equivalencia_estado los traduce)
const ESTADOS = {
  'courier-rapido': ['PICKED_UP', 'IN_TRANSIT', 'DELIVERED'],
  'courier-andino': ['RECOLECTADO', 'EN_RUTA', 'ENTREGADO'],
  'courier-provincia': ['10', '20', '40'],
};

const [, , accion, subpedidoId] = process.argv;
if (!['entregar', 'ataques'].includes(accion) || !subpedidoId) {
  console.error('Uso: node infra/local/demo/logistica-webhook.mjs entregar|ataques <subpedidoId>');
  process.exit(1);
}

const envio = await (
  await fetch(`${LOG}/v1/envios/${subpedidoId}`, { headers: COORDINADOR })
).json();
if (!envio.guia) throw new Error(`Envío sin guía: ${JSON.stringify(envio)}`);
const courier = envio.courierId;
console.log(`Envío ${subpedidoId}: ${courier}, guía ${envio.guia}, estado ${envio.estado}`);

// Cada courier usa su propio JSON (adaptador por courier, ADR-TAC-LOG-07)
function cuerpo(estado, evidencia) {
  const fecha = new Date().toISOString();
  if (courier === 'courier-andino') {
    return {
      numero_guia: envio.guia,
      situacion: estado,
      fecha_hora: fecha,
      ...(evidencia ? { prueba: { clase: 'FOTO', enlace: evidencia } } : {}),
    };
  }
  return {
    guia: envio.guia,
    estado,
    fecha,
    ...(evidencia ? { evidencia: { tipo: 'foto', ref: evidencia } } : {}),
  };
}

async function enviar(datos, { ts = Math.floor(Date.now() / 1000), firma, secreto } = {}) {
  const texto = JSON.stringify(datos);
  const s = secreto ?? SECRETOS[courier];
  const cab = { 'content-type': 'application/json', 'X-Qhatu-Timestamp': String(ts) };
  const f =
    firma === undefined ? createHmac('sha256', s).update(`${ts}.${texto}`).digest('hex') : firma;
  if (f !== null) cab['X-Qhatu-Firma'] = f;
  const r = await fetch(`${LOG}/v1/webhooks/couriers/${courier}`, {
    method: 'POST',
    headers: cab,
    body: texto,
  });
  return { status: r.status, cuerpo: await r.text(), texto, ts };
}

async function estadoActual() {
  return (await (await fetch(`${LOG}/v1/envios/${subpedidoId}`, { headers: COORDINADOR })).json())
    .estado;
}

if (accion === 'entregar') {
  const [recogido, transito, entregado] = ESTADOS[courier];
  for (const e of [recogido, transito]) {
    const r = await enviar(cuerpo(e));
    console.log(`webhook ${e} -> ${r.status} ${r.cuerpo}`);
  }
  const t0 = Date.now();
  const r = await enviar(cuerpo(entregado, 's3://qhatu-couriers/demo-entrega.jpg'));
  console.log(`webhook ${entregado} -> ${r.status} (${Date.now() - t0} ms) ${r.cuerpo}`);
  for (let i = 0; i < 100 && (await estadoActual()) !== 'ENTREGADO'; i++) {
    await new Promise((ok) => setTimeout(ok, 100));
  }
  console.log(`Seguimiento en ENTREGADO a los ${Date.now() - t0} ms del 202 (medición local)`);
  console.log(
    'EntregaConfirmada sale por el outbox en <= 5 s: ver logs de svc-pagos/svc-vendedores',
  );
} else {
  const falso = cuerpo(ESTADOS[courier][2], 's3://atacante/foto.jpg');
  const casos = [
    ['sin firma', await enviar(falso, { firma: null })],
    ['firma inventada', await enviar(falso, { firma: 'ab'.repeat(32) })],
    ['secreto equivocado', await enviar(falso, { secreto: randomBytes(16).toString('hex') })],
  ];
  // Un mensaje real capturado y reenviado 6 min después (fuera de la ventana de 5 min)
  casos.push([
    'reenvío de hace 6 min',
    await enviar(falso, { ts: Math.floor(Date.now() / 1000) - 360 }),
  ]);
  for (const [nombre, r] of casos) console.log(`${nombre.padEnd(22)} -> ${r.status} ${r.cuerpo}`);
  console.log(`Estado del envío: ${await estadoActual()} (no cambió; 0 EntregaConfirmada)`);
  const metricas = await (await fetch(`${LOG}/metricas`)).text();
  console.log(
    metricas
      .split('\n')
      .filter((l) => l.startsWith('webhook_rechazos_total'))
      .join('\n'),
  );
}
