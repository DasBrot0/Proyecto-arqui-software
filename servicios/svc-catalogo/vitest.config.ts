import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts', 'src/worker.ts'],
      // ESC-CAT-12: el pipeline falla si la cobertura de la lógica baja del 80%
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
