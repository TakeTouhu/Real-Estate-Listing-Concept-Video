-- Run by the migration image in production-mode, through Prisma's CLI with its own address (PT-11b2, C-11):
-- it fails unless its own connection is encrypted. pg_stat_ssl proves encryption alone; the unrelated
-- authority's runs prove verification.
DO $$
BEGIN
  IF (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'this connection is not encrypted';
  END IF;
END
$$;
