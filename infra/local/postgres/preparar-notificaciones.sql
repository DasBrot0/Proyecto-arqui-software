\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(4242);
SELECT 'CREATE ROLE qhatu_notificaciones LOGIN' WHERE NOT EXISTS
  (SELECT 1 FROM pg_roles WHERE rolname = 'qhatu_notificaciones') \gexec
\getenv clave NOTIFICACIONES_DB_PASSWORD
ALTER ROLE qhatu_notificaciones PASSWORD :'clave';
CREATE SCHEMA IF NOT EXISTS notificaciones;
GRANT USAGE, CREATE ON SCHEMA notificaciones TO qhatu_notificaciones;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA notificaciones TO qhatu_notificaciones;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA notificaciones TO qhatu_notificaciones;
COMMIT;
