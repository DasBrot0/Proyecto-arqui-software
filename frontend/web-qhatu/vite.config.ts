import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En desarrollo Vite hace de API Gateway: redirige cada ruta /v1 al servicio que la atiende
// (puertos de docker compose --profile app). En AWS todo va por Amazon API Gateway.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/v1/busqueda': 'http://localhost:3007',
      '/v1/sugerencias': 'http://localhost:3007',
      '/v1/productos': 'http://localhost:3000',
      '/v1/categorias': 'http://localhost:3000',
      '/v1/carrito': 'http://localhost:3002',
      '/v1/pedidos': 'http://localhost:3002',
    },
  },
});
