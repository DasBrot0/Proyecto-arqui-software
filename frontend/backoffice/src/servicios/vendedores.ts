// Cliente HTTP de svc-vendedores para la pestaña «Seguridad de datos» (ESC-VEN-11, ESC-VEN-05).
// La auditoría usa las cabeceras del analista de demo; el registro simula a un vendedor nuevo.
import { ANALISTA_DEMO } from './disputas';

const BASE = import.meta.env.VITE_API_URL ?? '';

export type TipoDocumento = 'DNI' | 'RUC';
export type EstadoVendedor = 'PENDIENTE' | 'VERIFICADO' | 'OBSERVADO' | 'RECHAZADO' | 'SUSPENDIDO';

// Lo que guarda la tabla `vendedor`: nunca el número en claro
export interface VendedorAuditoria {
  id: string;
  nombre: string;
  tipoDocumento: TipoDocumento;
  documentoCifrado: string; // AES-256-GCM: iv.etiqueta.datos en base64
  documentoIndice: string; // índice ciego HMAC-SHA256 (hex)
  categoria: string;
  estado: EstadoVendedor;
  motivo: string | null;
  intentosVerificacion: number;
  proximoIntentoEn: string | null;
  creadoEn: string;
  actualizadoEn: string;
}

export interface PanelAuditoria {
  items: VendedorAuditoria[];
  resumen: { total: number; porEstado: Record<EstadoVendedor, number>; alterados: number };
}

export interface SolicitudRegistro {
  nombre: string;
  tipoDocumento: TipoDocumento;
  numeroDocumento: string;
  categoria: string;
}

export interface ResultadoRegistro {
  status: number;
  cuerpo: { id?: string; estado?: string; error?: string };
}

export const apiVendedores = {
  auditoria: async (limite = 50): Promise<PanelAuditoria> => {
    const res = await fetch(`${BASE}/v1/auditoria/vendedores?limite=${limite}`, {
      headers: { 'X-Usuario-Id': ANALISTA_DEMO, 'X-Rol': 'analista' },
      cache: 'no-store',
    });
    if (!res.ok) {
      const cuerpo = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(cuerpo.error ?? `svc-vendedores no respondió (${res.status})`);
    }
    return (await res.json()) as PanelAuditoria;
  },

  // Cada registro es un usuario nuevo (en AWS el X-Usuario-Id lo pone el gateway desde Cognito)
  registrar: async (solicitud: SolicitudRegistro): Promise<ResultadoRegistro> => {
    const res = await fetch(`${BASE}/v1/vendedores`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Usuario-Id': crypto.randomUUID() },
      body: JSON.stringify(solicitud),
    });
    return { status: res.status, cuerpo: await res.json().catch(() => ({})) };
  },
};
