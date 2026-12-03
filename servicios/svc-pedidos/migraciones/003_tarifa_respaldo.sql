-- ESC-PED-01 (ADR-TAC-PED-01): el subpedido guarda si su envío se cobró con la tarifa de respaldo
-- por distrito porque Logística no respondió a tiempo. Permite auditar el costo asumido por Qhatu.
ALTER TABLE subpedido ADD COLUMN IF NOT EXISTS tarifa_respaldo BOOLEAN NOT NULL DEFAULT false;
