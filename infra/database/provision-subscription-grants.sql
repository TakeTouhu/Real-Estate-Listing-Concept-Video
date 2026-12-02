-- The privileges of the database role that runs provision-subscription, and nothing more (ADR-0206 Decision 4).
-- CI's production-mode job and PT-10 both apply this file. It makes no role and holds no credential: whoever
-- applies it names an existing role in psql's variable `role`, in one transaction:
--   psql -X -w -q -1 -v ON_ERROR_STOP=1 -v role=<name> -f infra/database/provision-subscription-grants.sql
-- The replay and the conflict read the whole subscription row; the command reads an organization's id alone, and
-- the audit insert returns only its id. No UPDATE, DELETE, DDL, sequence or other table.
GRANT USAGE ON SCHEMA public TO :"role";
GRANT SELECT, INSERT ON TABLE public.organization_subscriptions TO :"role";
GRANT SELECT (id) ON TABLE public.organizations TO :"role";
GRANT INSERT ON TABLE public.audit_logs TO :"role";
GRANT SELECT (id) ON TABLE public.audit_logs TO :"role";
