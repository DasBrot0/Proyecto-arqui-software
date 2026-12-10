// Medición local por HTTP. La prueba k6 adjunta representa la carga completa del escenario.
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const completa = process.argv.includes('--completa');
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = process.env.GATEWAY_URL || 'http://127.0.0.1:8080';
const CATALOGO = process.env.CATALOGO_URL || 'http://127.0.0.1:3000';
const usuario = '99999999-9999-4999-8999-999999999999';
const vendedor = '44444444-4444-4444-8444-444444444444';
async function pedir(base, ruta, method, body, id) {
  const inicio = performance.now();
  const r = await fetch(base + ruta, {
    method,
    headers: {
      'content-type': 'application/json',
      'X-Usuario-Id': id,
      'X-Rol': id === vendedor ? 'vendedor' : 'comprador',
      'Idempotency-Key': randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  return {
    http: r.status,
    ms: performance.now() - inicio,
    preparacion: Number(/dur=([\d.]+)/.exec(r.headers.get('server-timing') || '')?.[1]),
    datos: await r.json().catch(() => null),
  };
}
const p95 = (valores) => {
  const orden = [...valores].sort((a, b) => a - b);
  return orden.length ? Math.round(orden[Math.ceil(orden.length * 0.95) - 1] * 100) / 100 : null;
};
(async () => {
  const creado = await pedir(
    CATALOGO,
    '/v1/productos',
    'POST',
    {
      titulo: 'Artículo de prueba de carga ' + randomUUID().slice(0, 8),
      descripcion: '<p>Fixture de rendimiento local, sin datos reales.</p>',
      precio: 10,
      stock: 100000,
      categoriaId: '55555555-5555-4555-8555-555555555555',
    },
    vendedor,
  );
  if (creado.http !== 201)
    throw new Error('No se pudo preparar el producto: ' + JSON.stringify(creado));
  const productoId = creado.datos.productoId || creado.datos.id;
  if (!productoId) throw new Error('La API no devolvió el ID del producto');
  const cantidad = completa ? 5000 : 100,
    porSegundo = completa ? 20 : 1,
    segundos = completa ? 20 : 5;
  const usuarios = Array.from({ length: cantidad }, () => randomUUID());
  const carritos = [],
    checkouts = [],
    preparaciones = [],
    fallos = [];
  let siguiente = 0;
  try {
    await Promise.all(
      Array.from({ length: Math.min(100, cantidad) }, async () => {
        while (siguiente < cantidad) {
          const u = usuarios[siguiente++];
          try {
            const r = await pedir(BASE, '/v1/carrito', 'PUT', { productoId, cantidad: 1 }, u);
            carritos.push(r.ms);
            if (r.http !== 204) fallos.push({ fase: 'carrito', http: r.http });
          } catch (error) {
            fallos.push({ fase: 'carrito', error: error.message });
          }
        }
      }),
    );
    const inicio = performance.now(),
      pendientes = [];
    for (let i = 0; i < segundos * porSegundo; i++) {
      await pausa(Math.max(0, inicio + (i * 1000) / porSegundo - performance.now()));
      pendientes.push(
        (async () => {
          try {
            const r = await pedir(
              BASE,
              '/v1/pedidos',
              'POST',
              {
                direccionEntrega: { distrito: 'Miraflores', direccion: 'Prueba local' },
                contacto: { correo: 'carga@example.invalid' },
                items: [{ productoId, cantidad: 1 }],
              },
              usuario,
            );
            checkouts.push(r.ms);
            if (r.http !== 201) fallos.push({ fase: 'checkout', http: r.http });
            else if (Number.isFinite(r.preparacion)) preparaciones.push(r.preparacion);
          } catch (error) {
            fallos.push({ fase: 'checkout', error: error.message });
          }
        })(),
      );
    }
    await Promise.all(pendientes);
    console.log(
      JSON.stringify({
        alcance: 'Medición local, sin autoescalado AWS',
        carritosActivos: cantidad,
        solicitudesSimultaneasCarrito: Math.min(100, cantidad),
        checkoutsProgramadosPorSegundo: porSegundo,
        duracionProgramadaSegundos: segundos,
        productoId,
        muestras: {
          carrito: carritos.length,
          checkout: checkouts.length,
          preparacionSinCobro: preparaciones.length,
        },
        p95CarritoMs: p95(carritos),
        p95CheckoutHttpMs: p95(checkouts),
        p95PreparacionSinCobroMs: p95(preparaciones),
        umbralesObservados: {
          carrito: p95(carritos) !== null && p95(carritos) <= 300,
          checkoutSinCobro: preparaciones.length === checkouts.length && p95(preparaciones) <= 1500,
        },
        errores: fallos.length,
        detalleErrores: fallos.slice(0, 10),
        reproduccion: 'k6.carga.js para 5000 usuarios virtuales activos y 20 checkouts/s',
        inicio: new Date(Date.now() - (performance.now() - inicio)).toISOString(),
      }),
    );
  } finally {
    await Promise.all(
      Array.from({ length: 50 }, async () => {
        while (usuarios.length) {
          const u = usuarios.pop();
          if (u) await pedir(BASE, '/v1/carrito', 'DELETE', undefined, u).catch(() => {});
        }
      }),
    );
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
