// Ensayo de integración local. Usa exclusivamente APIs y las acciones del panel.
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const { randomUUID } = require('node:crypto');
const panel = process.env.EXPOSICION_URL || 'http://127.0.0.1:8090';
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const registros = [];
let token, producto, pedido;
async function estado() {
  const r = await fetch(panel + '/estado?pedido=' + (pedido || ''));
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
async function accion(nombre, datos = {}) {
  const r = await fetch(panel + '/accion', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Exposicion-Token': token },
    body: JSON.stringify({ accion: nombre, producto, pedido, ...datos }),
  });
  if (r.status !== 202) throw new Error(await r.text());
  for (let i = 0; i < 400; i++) {
    await esperar(500);
    const t = await (await fetch(panel + '/trabajo')).json();
    if (t.estado === 'error') throw new Error(nombre + ': ' + t.error);
    if (t.estado === 'terminado') return t.resultado;
  }
  throw new Error('Tiempo agotado: ' + nombre);
}
async function hasta(comprobar, ms = 60000) {
  const limite = Date.now() + ms;
  while (Date.now() < limite) {
    const s = await estado();
    if (comprobar(s)) return s;
    await esperar(1500);
  }
  throw new Error('No apareció la evidencia esperada');
}
function ok(nombre, datos) {
  registros.push({ escenario: nombre, datos });
  console.log('OK ' + nombre);
}
(async () => {
  token = /const token\s*=\s*['"]([^'"]+)['"]/.exec(await (await fetch(panel)).text())[1];
  const r = await fetch('http://127.0.0.1:3000/v1/productos', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Usuario-Id': '44444444-4444-4444-8444-444444444444',
      'X-Rol': 'vendedor',
    },
    body: JSON.stringify({
      titulo: 'Artículo de ensayo ' + randomUUID().slice(0, 8),
      descripcion: '<p>Producto exclusivo para pruebas de exposición.</p>',
      precio: 10,
      stock: 1000,
      categoriaId: '55555555-5555-4555-8555-555555555555',
    }),
  });
  assert.equal(r.status, 201);
  const p = await r.json();
  producto = p.productoId || p.id;
  assert.ok(producto);
  try {
    const rechazo = await accion('precio');
    assert.equal(rechazo.http, 409);
    assert.equal(rechazo.pedidosAntes, rechazo.pedidosDespues);
    ok('05', rechazo);
    const compra = await accion('compra');
    assert.equal(compra.http, 201);
    pedido = compra.datos.pedido.pedidoId;
    const s = await hasta(
      (s) =>
        s.evidencia?.pedido?.estado === 'pagado' &&
        s.evidencia.contratos.some((c) => c.recibidoPorLogistica) &&
        s.evidencia.notificaciones.some((n) => n.estado === 'ENVIADO'),
    );
    assert.ok(s.evidencia.contratos.every((c) => c.valido && c.recibidoPorLogistica));
    ok('08', s.evidencia.contratos);
    assert.equal((await accion('ajeno')).http, 404);
    ok('06', { http: 404 });
    const duplicado = await accion('duplicado');
    assert.deepEqual(duplicado.antes, duplicado.despues);
    assert.equal(duplicado.despues.confirmaciones, 1);
    ok('07', duplicado.despues);
    await accion('logisticaCaida');
    const respaldo = await accion('compra');
    assert.equal(respaldo.http, 201);
    assert.ok(respaldo.datos.pedido.subpedidos.every((s) => s.tarifaRespaldo));
    ok('01', { envio: respaldo.datos.pedido.envio });
    await accion('logisticaRecuperar');
    await accion('proveedorCaido');
    const circuito = await accion('circuito');
    assert.ok(circuito.resultados.some((r) => r.http === 503));
    assert.equal(circuito.salud.circuitos.correo, 'abierto');
    const falla = await accion('compra');
    assert.equal(falla.http, 201);
    pedido = falla.datos.pedido.pedidoId;
    const fallido = await hasta(
      (s) =>
        s.evidencia?.pedido?.estado === 'pagado' &&
        s.evidencia.notificaciones.some((n) => n.estado === 'FALLIDO'),
    );
    const eventId = fallido.evidencia.notificaciones[0].event_id;
    await accion('proveedorRecuperar');
    const recuperado = await hasta(
      (s) =>
        s.evidencia?.notificaciones.some((n) => n.event_id === eventId && n.estado === 'ENVIADO'),
      330000,
    );
    ok('02', { eventId, final: recuperado.evidencia.notificaciones });
    if (process.argv.includes('--esenciales')) {
      const carpeta = path.resolve(__dirname, '../../../node_modules/.cache/qhatu-exposicion');
      fs.mkdirSync(carpeta, { recursive: true });
      fs.writeFileSync(
        path.join(carpeta, 'comprobacion.json'),
        JSON.stringify({ fecha: new Date().toISOString(), resultados: registros }, null, 2),
      );
      console.log('Escenarios principales verificados');
      return;
    }
    await accion('canalesActivar');
    const push = await accion('compra');
    pedido = push.datos.pedido.pedidoId;
    const canales = await hasta(
      (s) =>
        s.evidencia?.notificaciones.some((n) => n.canal === 'push' && n.estado === 'ENVIADO') &&
        s.evidencia.notificaciones.some((n) => n.canal === 'correo' && n.estado === 'ENVIADO'),
    );
    ok('09', canales.evidencia.notificaciones);
    const pref = await accion('preferencia', { activo: false });
    assert.equal(pref[0].activo, false);
    const solo = await accion('compra');
    pedido = solo.datos.pedido.pedidoId;
    const soloPush = await hasta((s) =>
      s.evidencia?.notificaciones.some((n) => n.canal === 'push' && n.estado === 'ENVIADO'),
    );
    assert.ok(soloPush.evidencia.notificaciones.every((n) => n.canal !== 'correo'));
    await accion('preferencia', { activo: true });
    await accion('canalesDesactivar');
    const prueba = await accion('pruebasEstados');
    assert.ok(prueba.salida.includes('passed'));
    ok('10', { salida: prueba.salida.slice(-2000) });
    const base = await accion('rendimiento', { base: true });
    assert.equal(base.errores, 0);
    ok('03 breve', base);
    const replicas = await accion('replicas');
    assert.equal(replicas.tareas, 3);
    const camp = await accion('campana');
    const durante = await accion('rendimiento');
    assert.equal(durante.errores, 0);
    const fin = await hasta(
      (s) => s.campana?.envios.some((e) => e.estado === 'ENVIADO' && e.cantidad >= camp.cantidad),
      120000,
    );
    ok('04 breve', { campana: fin.campana, medicion: durante });
    const carpeta = path.resolve(__dirname, '../../../node_modules/.cache/qhatu-exposicion');
    fs.mkdirSync(carpeta, { recursive: true });
    fs.writeFileSync(
      path.join(carpeta, 'comprobacion.json'),
      JSON.stringify({ fecha: new Date().toISOString(), resultados: registros }, null, 2),
    );
    console.log(
      'Ensayo completo. Evidencia guardada en node_modules/.cache/qhatu-exposicion/comprobacion.json',
    );
  } finally {
    await accion('logisticaRecuperar').catch(() => {});
    await accion('proveedorRecuperar').catch(() => {});
    await accion('preferencia', { activo: true }).catch(() => {});
    await accion('canalesDesactivar').catch(() => {});
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
