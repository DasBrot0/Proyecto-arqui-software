import { CorreoSes } from './proveedores/ses';
import type { Canal, ProveedorMensajeria } from './dominio/mensaje';
import type { PoliticaProveedor } from './enviador';
import { CorreoHttp, ProveedorSimulado, WhatsAppCloudApi } from './proveedores/proveedores';

// Configuración del ambassador (ver .env.example). Las credenciales llegan como variables de
// entorno inyectadas desde AWS Secrets Manager en la definición de la tarea ECS.
type Entorno = Record<string, string | undefined>;

const numero = (v: string | undefined, porDefecto: number) =>
  v === undefined || v === '' ? porDefecto : Number(v);

export function leerPolitica(env: Entorno = process.env): PoliticaProveedor {
  return {
    timeoutMs: numero(env.TIMEOUT_MS, 3000),
    reintento: {
      intentos: numero(env.REINTENTOS, 3),
      esperaBaseMs: numero(env.ESPERA_BASE_MS, 200),
      esperaMaximaMs: numero(env.ESPERA_MAXIMA_MS, 2000),
    },
    interruptor: {
      umbralErrorPorcentaje: numero(env.CIRCUITO_UMBRAL_PORCENTAJE, 50),
      volumenMinimo: numero(env.CIRCUITO_VOLUMEN_MINIMO, 5),
      esperaReaperturaMs: numero(env.CIRCUITO_ESPERA_MS, 30000),
    },
    tasa: {
      capacidad: numero(env.TASA_CAPACIDAD, 20),
      porSegundo: numero(env.TASA_POR_SEGUNDO, 10),
    },
  };
}

function requerida(env: Entorno, nombre: string): string {
  const valor = env[nombre];
  if (!valor) throw new Error(`Falta la variable de entorno ${nombre}`);
  return valor;
}

export function crearProveedores(env: Entorno = process.env): Record<Canal, ProveedorMensajeria> {
  const fallas = numero(env.SIMULADO_PORCENTAJE_FALLAS, 0);
  const latencia = numero(env.SIMULADO_LATENCIA_MS, 50);
  return {
    ...(env.PUSH_MODO === 'simulado'
      ? { push: new ProveedorSimulado('push-simulado', fallas, latencia) }
      : {}),
    whatsapp:
      env.WHATSAPP_MODO === 'real'
        ? new WhatsAppCloudApi(requerida(env, 'WHATSAPP_API_URL'), requerida(env, 'WHATSAPP_TOKEN'))
        : new ProveedorSimulado('whatsapp-simulado', fallas, latencia),
    correo:
      env.CORREO_MODO === 'ses'
        ? new CorreoSes(requerida(env, 'SES_REMITENTE'))
        : env.CORREO_MODO === 'real'
          ? new CorreoHttp(
              requerida(env, 'CORREO_API_URL'),
              requerida(env, 'CORREO_TOKEN'),
              env.SES_REMITENTE ?? 'notificaciones@qhatu.pe',
            )
          : new ProveedorSimulado('correo-simulado', fallas, latencia),
  };
}

export const puerto = numero(process.env.PORT, 9100);
