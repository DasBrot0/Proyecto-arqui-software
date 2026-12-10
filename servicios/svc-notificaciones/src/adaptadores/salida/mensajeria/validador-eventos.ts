import { ESQUEMA_CAMPANA } from './campana-schema';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import type { EventoDominio } from '../../../dominio/eventos';

// Valida los eventos contra los JSON Schema de contratos/eventos (draft 2020-12).
// En la imagen Docker la carpeta se monta y se indica con CONTRATOS_DIR.
export const DIRECTORIO_CONTRATOS =
  process.env.CONTRATOS_DIR || path.resolve(__dirname, '../../../../../../contratos/eventos');

export class EventoInvalidoError extends Error {}

export class ValidadorEventos {
  private readonly validadores = new Map<string, ValidateFunction>();

  constructor(directorio: string = DIRECTORIO_CONTRATOS) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    this.validadores.set('CampanaSolicitada.v1', ajv.compile(ESQUEMA_CAMPANA));
    for (const archivo of readdirSync(directorio).filter((a) => a.endsWith('.json'))) {
      const esquema = JSON.parse(readFileSync(path.join(directorio, archivo), 'utf8'));
      // DisputaAbierta.v1.json -> DisputaAbierta.v1
      this.validadores.set(archivo.replace(/\.json$/, ''), ajv.compile(esquema));
    }
  }

  validar(evento: unknown): EventoDominio {
    const e = evento as Partial<EventoDominio> | null;
    const validar = this.validadores.get(`${e?.tipo}.v${e?.version}`);
    if (!validar) {
      throw new EventoInvalidoError(`No hay contrato para ${e?.tipo}.v${e?.version}`);
    }
    if (!validar(evento)) {
      throw new EventoInvalidoError(
        `${e?.tipo} no cumple el contrato: ${JSON.stringify(validar.errors)}`,
      );
    }
    return evento as EventoDominio;
  }
}
