// Ejecutar con el perfil app y DATABASE_URL_PRUEBAS apuntando a su base de desarrollo.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { Client } = require('pg');
const amqp = require('amqplib');

async function probar() {
  const usuario = randomUUID(),
    producto = randomUUID(),
    vendedor = randomUUID(),
    pago = randomUUID();
  const servidores = [];
  const db = new Client({
    connectionString:
      process.env.DATABASE_URL_PRUEBAS || 'postgres://qhatu:qhatu@localhost:5432/pedidos',
  });
  const conexion = await amqp.connect('amqp://qhatu:qhatu@localhost:5672');
  const cobros = [];
  try {
    await db.connect();
    for (const [puerto, ruta, respuesta] of [
      [
        3000,
        '/v1/precios-stock/consultas',
        {
          items: [
            {
              productoId: producto,
              vendedorId: vendedor,
              precio: '10.00',
              stockDisponible: 5,
              estado: 'disponible',
            },
          ],
        },
      ],
      [3004, '/v1/cotizaciones', { costo: '3.00', plazoDias: 2 }],
      [3005, '/v1/cobros', { cobroId: pago, estado: 'pendiente' }],
    ]) {
      const servidor = createServer((req, res) => {
        if (req.method !== 'POST' || req.url !== ruta) {
          res.writeHead(404).end();
          return;
        }
        if (puerto === 3005) cobros.push(req.headers['idempotency-key']);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(respuesta));
      });
      servidor.listen(puerto, '127.0.0.1');
      await once(servidor, 'listening');
      servidores.push(servidor);
    }
    const headers = {
      'X-Usuario-Id': usuario,
      'X-Rol': 'comprador',
      'content-type': 'application/json',
      'Idempotency-Key': randomUUID(),
    };
    const api = (ruta, method = 'GET', body) =>
      fetch('http://127.0.0.1:3002/v1/' + ruta, { method, headers, body: JSON.stringify(body) });
    assert.equal((await api('carrito', 'PUT', { productoId: producto, cantidad: 2 })).status, 204);
    const carrito = await (await api('carrito?distrito=Lima')).json();
    assert.equal(carrito.grupos[0].subtotal, '20.00');
    assert.equal(carrito.grupos[0].envio, '3.00');
    const body = {
      direccionEntrega: { distrito: 'Lima', direccion: 'Prueba' },
      contacto: { correo: 'prueba@example.invalid' },
    };
    const creado = await api('pedidos', 'POST', body);
    assert.equal(creado.status, 201);
    const { pedido } = await creado.json();
    assert.equal(pedido.total, '23.00');
    assert.equal((await api('pedidos', 'POST', body)).status, 200);
    assert.deepEqual(cobros, [pedido.pedidoId]);
    const evento = {
      tipo: 'PagoConfirmado',
      version: 1,
      productor: 'svc-pagos',
      eventId: randomUUID(),
      ocurridoEn: new Date().toISOString(),
      correlationId: usuario,
      datos: {
        pagoId: pago,
        pedidoId: pedido.pedidoId,
        monto: '23.00',
        moneda: 'PEN',
        confirmadoEn: new Date().toISOString(),
      },
    };
    const canal = await conexion.createConfirmChannel();
    for (let copia = 0; copia < 2; copia++)
      canal.publish('qhatu.eventos', 'PagoConfirmado.v1', Buffer.from(JSON.stringify(evento)), {
        persistent: true,
      });
    await canal.waitForConfirms();
    for (let intento = 0; intento < 50; intento++) {
      const { rows } = await db.query(
        "SELECT (SELECT count(*) FROM outbox WHERE publicado_en IS NOT NULL AND contenido->'datos'->>'pedidoId'=$1) AS publicados, (SELECT count(*) FROM notificaciones.envio WHERE event_id=$2 AND estado='ENVIADO') AS enviados",
        [pedido.pedidoId, evento.eventId],
      );
      if (rows[0].publicados === '1' && rows[0].enviados === '1') {
        assert.equal((await (await api('pedidos/' + pedido.pedidoId)).json()).estado, 'pagado');
        console.log('Compra, outbox y notificación verificados en Docker');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('El evento no completó el flujo en Docker');
  } finally {
    for (const servidor of servidores) servidor.close();
    await conexion.close();
    await db.end();
  }
}
probar().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
