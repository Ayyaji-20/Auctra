-- Only initialize pg_cron when migrating the configured cron database
-- (skips gracefully in Prisma shadow databases and ephemeral test databases)
DO $$
BEGIN
  IF current_database() = current_setting('cron.database_name', true) THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;

    GRANT USAGE ON SCHEMA cron TO PUBLIC;

    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup_expired_otp_requests') THEN
      PERFORM cron.unschedule('cleanup_expired_otp_requests');
    END IF;

    PERFORM cron.schedule(
      'cleanup_expired_otp_requests',
      '0 * * * *',
      $job$DELETE FROM otp_requests WHERE expires_at < NOW() - INTERVAL '1 day'$job$
    );
  END IF;
END $$;
