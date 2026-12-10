import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En desarrollo Vite redirige /v1/disputas a svc-vendedores (docker compose --profile app).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/v1/disputas': 'http://localhost:3006',
      '/v1/operaciones': 'http://localhost:3005',
      '/v1/webhooks/pasarela': 'http://localhost:3005',
      '/v1/auditoria': 'http://localhost:3006',
      '/v1/vendedores': 'http://localhost:3006',
    },
  },
});
