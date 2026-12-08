import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En desarrollo Vite hace de API Gateway: redirige cada ruta /v1 al servicio que la atiende
// (puertos de docker compose --profile app). En AWS todo va por Amazon API Gateway.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/v1/busqueda': 'http://localhost:3007', // incluye /v1/busqueda/productos/{id}/similares
      '/v1/sugerencias': 'http://localhost:3007',
      '/v1/productos': 'http://localhost:3000',
      '/v1/categorias': 'http://localhost:3000',
      // svc-pedidos exige X-Rol: en AWS el API Gateway lo deriva de los grupos de Cognito del JWT
      '/v1/carrito': { target: 'http://localhost:3002', headers: { 'X-Rol': 'comprador' } },
      '/v1/pedidos': { target: 'http://localhost:3002', headers: { 'X-Rol': 'comprador' } },
      '/v1/vendedor/subpedidos': {
        target: 'http://localhost:3002',
        headers: { 'X-Rol': 'vendedor' },
      },
      '/v1/asistente': 'http://localhost:3008',
      '/v1/pagos': 'http://localhost:3005',
      // Perfil público del vendedor y reseñas, solo lectura como en nginx (web-qhatu.conf):
      // otro método o la lista de observados del analista responden 404
      '/v1/vendedores': {
        target: 'http://localhost:3006',
        bypass: (req) =>
          req.method !== 'GET' || /^\/v1\/vendedores\/observados/i.test(req.url ?? '')
            ? false
            : undefined,
      },
      // El canal en vivo no pasa por aquí: la web abre ws://localhost:3010 (svc-tiempo-real)
    },
  },
});
