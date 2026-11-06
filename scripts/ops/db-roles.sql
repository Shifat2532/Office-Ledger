-- Office Ledger — least-privilege application role (docs/DB-ROLES.md).
--
-- Run by the database OWNER (the privileged role used for migrations and backups),
-- connected to the application database, after every migration:
--   APP_DB_PASSWORD=… psql -X -v ON_ERROR_STOP=1 -f db-roles.sql      (scripts/ops/db-roles.sh)
--
-- Idempotent. Changes privileges only: no schema, data, trigger or constraint is
-- modified. The password is read from the environment (never stored here, never on
-- a command line); if APP_DB_PASSWORD is missing the statement below fails.

\set app_role ledger_app
\getenv app_pw APP_DB_PASSWORD

-- 1. The role: may log in, nothing else (no superuser, no DDL rights, no role/db creation).
SELECT format('CREATE ROLE %I LOGIN', :'app_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec
ALTER ROLE :"app_role" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'app_pw';
-- Never member of a privileged role (NOINHERIT is defence in depth).
SELECT format('REVOKE %I FROM %I', r.rolname, :'app_role')
FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = :'app_role') \gexec

-- 2. Connect + use the schema. No CREATE on the schema (no tables, functions, …).
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_role') \gexec
GRANT USAGE ON SCHEMA public TO :"app_role";
REVOKE CREATE ON SCHEMA public FROM :"app_role";

-- 3. Ordinary tables: read and write rows only. TRUNCATE/REFERENCES/TRIGGER never.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_role";

-- 4. Immutable history: append and read only.
REVOKE UPDATE, DELETE ON "attendance_events", "audit_logs" FROM :"app_role";

-- 5. Migration bookkeeping: read only (used by /api/health).
REVOKE INSERT, UPDATE, DELETE ON "_prisma_migrations" FROM :"app_role";

-- 6. Sequences: nextval/currval only (no setval).
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM :"app_role";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_role";

-- 7. Tables and sequences created by future migrations get the same row-level rights
--    automatically. Default privileges are tied to the role that CREATES the objects,
--    so name the actual table owner (whoever runs this script). Steps 4 and 5 are
--    re-applied by this script after every migration.
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', tableowner, :'app_role')
FROM pg_tables WHERE schemaname = 'public' AND tablename = '_prisma_migrations' \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', tableowner, :'app_role')
FROM pg_tables WHERE schemaname = 'public' AND tablename = '_prisma_migrations' \gexec

-- 8. Report what the role can do (shown in the deploy log).
SELECT 'ledger_app ' || string_agg(table_name || '=' || privs, ' ' ORDER BY table_name) AS grants
FROM (
  SELECT table_name, string_agg(left(privilege_type, 1), '' ORDER BY privilege_type) AS privs
  FROM information_schema.role_table_grants
  WHERE grantee = :'app_role' AND table_schema = 'public'
    AND table_name IN ('attendance', 'attendance_events', 'audit_logs', '_prisma_migrations')
  GROUP BY table_name
) g;
