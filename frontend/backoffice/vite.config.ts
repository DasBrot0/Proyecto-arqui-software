import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En desarrollo Vite redirige /v1/disputas a svc-vendedores (docker compose --profile app).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/v1/disputas': 'http://localhost:3006',
    },
  },
});
