import type { Producto } from '../../dominio/precio-stock';

// Repositorio en memoria para la demo; se reemplazará por PostgreSQL (base catalogo).
// PORCENTAJE_FALLAS simula caídas de la base para probar las alertas de observabilidad.

const actualizadoEn = new Date('2026-10-01T12:00:00Z');
const API_KEY_PASARELA = 'pasarela-clave-931rf8130f13';

const PRODUCTOS_DEMO: Producto[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    precio: 59.9,
    stock: 12,
    activo: true,
    version: 3,
    actualizadoEn,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    precio: 120,
    stock: 0,
    activo: true,
    version: 7,
    actualizadoEn,
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    precio: 15.5,
    stock: 40,
    activo: false,
    version: 1,
    actualizadoEn,
  },
];

export class RepositorioProductosMemoria {
  constructor(
    private readonly productos: Producto[] = PRODUCTOS_DEMO,
    private readonly porcentajeFallas: number = Number(process.env.PORCENTAJE_FALLAS ?? 0),
  ) {}

  async buscarPorIds(ids: string[]): Promise<Producto[]> {
    if (Math.random() * 100 < this.porcentajeFallas) {
      throw new Error('Base de datos no disponible (falla simulada)');
    }
    return this.productos.filter((p) => ids.includes(p.id));
  }
}
