// Envía un webhook firmado (HMAC-SHA256) a svc-pagos como lo haría la pasarela.
// Uso: PASARELA_SECRETO_WEBHOOK=... npm run simular-webhook -w @qhatu/svc-pagos -- sim-<pedidoId>
// (URL_PAGOS=http://localhost:3005 por defecto)
import { firmarCuerpo } from '../src/dominio/firma-webhook';

const referencia = process.argv[2];
const secreto = process.env.PASARELA_SECRETO_WEBHOOK ?? '';
const url = `${process.env.URL_PAGOS ?? 'http://localhost:3005'}/v1/webhooks/pasarela`;

async function main() {
  if (!referencia || !secreto) {
    console.error('Indica la referencia del cobro y la variable PASARELA_SECRETO_WEBHOOK');
    process.exit(1);
  }
  const cuerpo = JSON.stringify({ referencia });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-firma': firmarCuerpo(cuerpo, secreto) },
    body: cuerpo,
  });
  console.log(res.status, await res.text());
}

void main();
