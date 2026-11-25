import { Client } from 'pg';

// Las pruebas de integración con infraestructura real (docker compose up -d) se saltan si
// PostgreSQL no responde; las unitarias y de API usan adaptadores en memoria.
export const URL_PRUEBAS =
  process.env.DATABASE_URL_PRUEBAS ?? 'postgres://qhatu:qhatu@localhost:5432/vendedores';

export async function postgresDisponible(url: string = URL_PRUEBAS): Promise<boolean> {
  const cliente = new Client({ connectionString: url, connectionTimeoutMillis: 1500 });
  try {
    await cliente.connect();
    await cliente.end();
    return true;
  } catch {
    return false;
  }
}
