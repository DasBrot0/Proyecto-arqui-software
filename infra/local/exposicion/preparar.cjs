const { spawnSync } = require('node:child_process');
const path = require('node:path');
const raiz = path.resolve(__dirname, '../../..');
const env = {
  ...process.env,
  POSTGRES_PUERTO: process.env.POSTGRES_PUERTO || '15432',
  AMBASSADOR_PORCENTAJE_FALLAS: '0',
};
function ejecutar(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: raiz, env, stdio: 'inherit', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status || 1);
}
ejecutar('docker', ['info', '--format', 'Motor Docker {{.ServerVersion}}']);
// Construcción secuencial para evitar timeouts de npm y picos de memoria en la laptop.
for (const servicio of [
  'svc-catalogo',
  'svc-catalogo-worker',
  'svc-busqueda',
  'svc-pedidos',
  'svc-notificaciones',
  'notificaciones-ambassador',
  'svc-vendedores',
  'svc-logistica',
  'svc-pagos',
  'catalogo-mcp',
  'svc-asistente',
  'svc-tiempo-real',
  'web-qhatu',
  'backoffice',
]) {
  ejecutar('docker', ['compose', 'build', servicio]);
}
ejecutar('docker', ['compose', 'up', '-d', '--wait', '--wait-timeout', '180']);
// Un worker reiniciado obtiene un namespace de red nuevo. Reenlazar siempre su sidecar.
ejecutar('docker', [
  'compose',
  'up',
  '-d',
  '--force-recreate',
  '--no-deps',
  'notificaciones-ambassador',
]);
ejecutar(process.execPath, ['infra/local/demo/sembrar-demo.mjs']);
console.log('Tienda http://localhost:8080 · Mis pedidos http://localhost:8080/pedidos');
console.log('Ejecuta npm run exposicion y abre http://127.0.0.1:8090');
