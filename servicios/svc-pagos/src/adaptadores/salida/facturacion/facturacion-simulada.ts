import type { ProveedorFacturacion } from '../../../dominio/puertos';

// Adaptador simulado del puerto ProveedorFacturacion (OSE/PSE, ADR-PAG-06). Numera los
// comprobantes con la serie F001; `fallar` permite probar los reintentos.
export class FacturacionSimulada implements ProveedorFacturacion {
  private correlativo = 0;

  constructor(private fallar = 0) {}

  async emitir(): Promise<{ numero: string }> {
    if (this.fallar > 0) {
      this.fallar--;
      throw new Error('Proveedor de facturación no disponible (falla simulada)');
    }
    this.correlativo++;
    return { numero: `F001-${String(this.correlativo).padStart(8, '0')}` };
  }
}
