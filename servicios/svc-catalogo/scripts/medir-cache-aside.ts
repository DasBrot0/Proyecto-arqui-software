// Mide el efecto de Cache-Aside en GET /v1/productos/:id (evidencia del escenario de rendimiento).
// Hace N lecturas forzando el fallo de caché (borra cat:producto:{id} antes de cada una: la lectura
// va a PostgreSQL y vuelve a guardar) y N lecturas con la caché caliente (acierto en Redis), y
// reporta p50, p95 y promedio de cada grupo junto con cache_operaciones_total del servicio.
//
//   npm run medir-cache -w @qhatu/svc-catalogo
//   CATALOGO_URL=http://localhost:3000 REDIS_URL=redis://localhost:6379 N=200 npm run medir-cache -w @qhatu/svc-catalogo
//
// LIMITACIÓN (declararla al presentar): en docker compose la base, Redis y el servicio están en la
// misma máquina, sin latencia de red real entre ElastiCache, RDS y Fargate; los tiempos salen muy
// juntos y con ruido. El resultado local solo muestra la tendencia (acierto < fallo) y que el
// código registra la duración; no valida el umbral del escenario, que debe medirse en AWS.
import Redis from 'ioredis';

const URL_CATALOGO = process.env.CATALOGO_URL ?? 'http://localhost:3000';
const URL_REDIS = process.env.REDIS_URL ?? 'redis://localhost:6379';
const PRODUCTO = process.env.PRODUCTO_ID ?? '11111111-1111-4111-8111-111111111111';
const N = Number(process.env.N ?? 100);

function percentil(valores: number[], p: number): number {
  const orden = [...valores].sort((a, b) => a - b);
  return orden[Math.min(orden.length - 1, Math.ceil((p / 100) * orden.length) - 1)];
}

function resumen(nombre: string, ms: number[]) {
  const promedio = ms.reduce((a, b) => a + b, 0) / ms.length;
  return {
    lectura: nombre,
    n: ms.length,
    p50_ms: +percentil(ms, 50).toFixed(2),
    p95_ms: +percentil(ms, 95).toFixed(2),
    promedio_ms: +promedio.toFixed(2),
  };
}

async function leer(): Promise<number> {
  const inicio = performance.now();
  const res = await fetch(`${URL_CATALOGO}/v1/productos/${PRODUCTO}`);
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`GET /v1/productos/${PRODUCTO} respondió ${res.status}`);
  return performance.now() - inicio;
}

async function principal() {
  const redis = new Redis(URL_REDIS);
  const clave = `cat:producto:${PRODUCTO}`;
  try {
    await leer(); // calentamiento (conexiones HTTP y pool de PostgreSQL)

    const fallos: number[] = [];
    for (let i = 0; i < N; i++) {
      await redis.del(clave);
      fallos.push(await leer());
    }

    await leer(); // deja la ficha en caché
    const aciertos: number[] = [];
    for (let i = 0; i < N; i++) aciertos.push(await leer());

    console.table([
      resumen('fallo de caché (PostgreSQL + guardar en Redis)', fallos),
      resumen('acierto de caché (Redis)', aciertos),
    ]);
    const metricas = await (await fetch(`${URL_CATALOGO}/metricas`)).text();
    console.log(
      metricas
        .split('\n')
        .filter((l) => l.startsWith('cache_operaciones_total'))
        .join('\n'),
    );
    console.log(
      '\nMedición LOCAL (docker compose): sin latencia de red real; usar solo como tendencia.',
    );
  } finally {
    redis.disconnect();
  }
}

principal().catch((err) => {
  console.error(err);
  process.exit(1);
});
