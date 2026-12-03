// Envía un webhook de la pasarela a svc-pagos con el esquema x-signature (ts + v1), como Mercado Pago.
// Uso: PASARELA_SECRETO_WEBHOOK=solo-desarrollo-webhook npm run simular-webhook -w @qhatu/svc-pagos -- \
//        sim-<pedidoId> [--antiguedad=600] [--alterar]
//   --antiguedad=N  firma con una marca de tiempo de hace N segundos (reenvío viejo: > 300 → 401)
//   --alterar       cambia la firma (webhook falso → 401)
// (URL_PAGOS=http://localhost:3005 por defecto)
import { randomUUID } from 'node:crypto';
import { firmarXSignature } from '../src/adaptadores/salida/pasarela/x-signature';

const args = process.argv.slice(2);
const referencia = args.find((a) => !a.startsWith('--'));
const antiguedad = Number(args.find((a) => a.startsWith('--antiguedad='))?.split('=')[1] ?? 0);
const alterar = args.includes('--alterar');
const secreto = process.env.PASARELA_SECRETO_WEBHOOK ?? '';
const url = `${process.env.URL_PAGOS ?? 'http://localhost:3005'}/v1/webhooks/pasarela`;

async function main() {
  if (!referencia || !secreto) {
    console.error('Indica la referencia del cobro y la variable PASARELA_SECRETO_WEBHOOK');
    process.exit(1);
  }
  const requestId = randomUUID();
  let firma = firmarXSignature(
    referencia,
    requestId,
    Math.floor(Date.now() / 1000) - antiguedad,
    secreto,
  );
  if (alterar) firma = firma.replace(/v1=./, (m) => (m.endsWith('0') ? 'v1=1' : 'v1=0'));
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': requestId,
      'x-signature': firma,
    },
    body: JSON.stringify({ referencia }),
  });
  console.log(res.status, await res.text());
}

void main();
