// Demo del flujo principal + avisos en vivo (WebSocket) contra el stack local de docker compose.
// 1) Abre ws://localhost:3010 como el vendedor de los datos de demo (svc-tiempo-real, canal local).
// 2) Compra 1 unidad de la «Chompa de alpaca» por el gateway local (nginx de web-qhatu, :8080):
//    carrito (svc-pedidos) -> checkout -> cobro (svc-pagos, pasarela simulada) -> PagoConfirmado
//    -> SubpedidoCreado. Cada evento llega al vendedor por WebSocket sin recargar.
// 3) Imprime el estado final del pedido y el tiempo desde el checkout hasta cada aviso.
//
//   node infra/local/demo/compra-en-vivo.mjs          (Node 22+: WebSocket y fetch globales)
//
// Los tiempos son de un entorno local (todo en una máquina): sirven para ver el flujo, no para
// validar los umbrales de los escenarios en producción.
const VENDEDOR = '44444444-4444-4444-8444-444444444444';
const COMPRADOR = '99999999-9999-4999-8999-999999999999';
const PRODUCTO = '11111111-1111-4111-8111-111111111111';
const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:8080';
const WS = process.env.WS_URL ?? 'ws://localhost:3010';

let t0 = 0;
const avisos = [];
const ws = new WebSocket(`${WS}/?usuarioId=${VENDEDOR}`);
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data));
  avisos.push(m.tipo);
  const ms = t0 ? ` (+${Date.now() - t0} ms desde el checkout)` : '';
  console.log(`WS vendedor <- ${m.tipo}${ms}`);
};
// Si svc-tiempo-real está caído, la compra sigue igual (ESC-TRE-02: el canal no está en el camino crítico).
const canalAbierto = await new Promise((ok) => {
  ws.onopen = () => ok(true);
  ws.onerror = () => ok(false);
});
if (!canalAbierto) {
  console.log(`WS vendedor: no se pudo abrir ${WS} (svc-tiempo-real caído); la compra sigue igual`);
}

const cab = { 'content-type': 'application/json', 'X-Usuario-Id': COMPRADOR };
const r1 = await fetch(`${GATEWAY}/v1/carrito/items/${PRODUCTO}`, {
  method: 'PUT',
  headers: cab,
  body: JSON.stringify({ cantidad: 1 }),
});
console.log('PUT /v1/carrito/items ->', r1.status);

t0 = Date.now();
const r2 = await fetch(`${GATEWAY}/v1/pedidos`, {
  method: 'POST',
  headers: { ...cab, 'Idempotency-Key': crypto.randomUUID() },
  body: JSON.stringify({
    direccionEntrega: { distrito: 'Miraflores', direccion: 'Av. Larco 123' },
    contacto: { correo: 'comprador@example.com', telefono: '+51999999999' },
  }),
});
const cuerpo = await r2.json();
console.log('POST /v1/pedidos ->', r2.status, `(${Date.now() - t0} ms)`, cuerpo.error ?? '');
const pedidoId = cuerpo.pedido?.pedidoId;

await new Promise((ok) => setTimeout(ok, 8000));
if (pedidoId) {
  const p = await (await fetch(`${GATEWAY}/v1/pedidos/${pedidoId}`, { headers: cab })).json();
  console.log('Pedido', pedidoId, '->', p.pedido?.estado ?? p.estado ?? JSON.stringify(p));
}
console.log('Avisos recibidos por el vendedor:', avisos.join(', ') || 'ninguno (canal caído)');
if (canalAbierto) ws.close();
