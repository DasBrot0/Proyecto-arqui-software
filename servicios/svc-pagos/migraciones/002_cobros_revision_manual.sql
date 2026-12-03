-- ESC-PAG-01 / ADR-TAC-PAG-01: un cobro que sigue pendiente pasado el tiempo máximo de
-- verificación (5 min) se marca para revisión manual; la verificación automática deja de
-- consultarlo y lo cierra la conciliación diaria.
ALTER TABLE cobros ADD COLUMN IF NOT EXISTS revision_manual_desde TIMESTAMPTZ;
DROP INDEX IF EXISTS cobros_pendientes;
CREATE INDEX IF NOT EXISTS cobros_pendientes ON cobros (creado_en)
  WHERE estado = 'pendiente' AND revision_manual_desde IS NULL;
