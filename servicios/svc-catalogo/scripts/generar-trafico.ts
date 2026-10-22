// Genera tráfico continuo contra svc-catalogo para ver las métricas en Grafana.
// Uso: npm run trafico -w @qhatu/svc-catalogo   (URL_CATALOGO=http://localhost:3000 por defecto)

const URL_CATALOGO = process.env.URL_CATALOGO ?? 'http://localhost:3000';
const IDS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
];

let enviadas = 0;
let errores = 0;

async function enviar(): Promise<void> {
  const productoIds = IDS.filter(() => Math.random() < 0.7);
  try {
    const res = await fetch(`${URL_CATALOGO}/v1/precios-stock/consultas`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productoIds }),
    });
    if (res.status >= 500) errores++;
  } catch {
    errores++;
  }
  enviadas++;
}

setInterval(() => void enviar(), 100);
setInterval(() => {
  console.log(`enviadas=${enviadas} errores=${errores}`);
}, 5000);
