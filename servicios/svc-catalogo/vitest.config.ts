import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Puntos de entrada y adaptadores que necesitan infraestructura real (PostgreSQL, RabbitMQ);
      // los cubren las pruebas de integración cuando hay Docker (test/integracion/postgres.test.ts)
      exclude: [
        'src/index.ts',
        'src/worker.ts',
        'src/composicion.ts',
        'src/dominio/puertos.ts',
        'src/adaptadores/salida/postgres/**',
        'src/adaptadores/salida/mensajeria/publicador-outbox.ts',
        'src/adaptadores/salida/mensajeria/topologia.ts',
        'src/adaptadores/entrada/consumidores.ts',
      ],
      // ESC-CAT-12: el pipeline falla si la cobertura de la lógica baja del 80%
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
