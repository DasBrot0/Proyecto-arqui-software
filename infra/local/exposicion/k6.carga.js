import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const sinCobro = new Trend('checkout_sin_cobro_ms', true);
const base = __ENV.BASE_URL || 'http://host.docker.internal:8080';
const producto = __ENV.PRODUCTO_ID;
export const options = {
  scenarios: {
    carritos: { executor: 'constant-vus', vus: 5000, duration: '60s', exec: 'carrito' },
    checkout: {
      executor: 'constant-arrival-rate',
      rate: 20,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 50,
      maxVUs: 200,
      exec: 'checkout',
    },
  },
  thresholds: {
    'http_req_duration{operacion:carrito}': ['p(95)<=300'],
    checkout_sin_cobro_ms: ['p(95)<=1500'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    dropped_iterations: ['count==0'],
  },
};
export function setup() {
  if (!producto)
    throw new Error('Define PRODUCTO_ID con un producto exclusivo de prueba y stock suficiente');
}
function identidad() {
  return 'bbbbbbbb-bbbb-4bbb-8bbb-' + String(__VU).padStart(12, '0');
}
function opciones(operacion) {
  return {
    headers: {
      'Content-Type': 'application/json',
      'X-Usuario-Id': identidad(),
      'Idempotency-Key': 'k6-' + __VU + '-' + __ITER + '-' + Date.now(),
    },
    tags: { operacion },
  };
}
export function carrito() {
  const r = http.put(
    base + '/v1/carrito',
    JSON.stringify({ productoId: producto, cantidad: 1 }),
    opciones('carrito'),
  );
  check(r, { 'carrito 204': (r) => r.status === 204 });
  sleep(1);
}
export function checkout() {
  const r = http.post(
    base + '/v1/pedidos',
    JSON.stringify({
      direccionEntrega: { distrito: 'Miraflores', direccion: 'Carga k6' },
      contacto: { correo: 'k6@example.invalid' },
      items: [{ productoId: producto, cantidad: 1 }],
    }),
    opciones('checkout'),
  );
  check(r, { 'checkout 201': (r) => r.status === 201 });
  const tiempo = /dur=([\d.]+)/.exec(r.headers['Server-Timing'] || '');
  check(tiempo, { 'medición antes del cobro presente': (t) => !!t });
  if (tiempo) sinCobro.add(Number(tiempo[1]));
}
