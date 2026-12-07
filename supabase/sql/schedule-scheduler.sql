-- Run ONCE in the Supabase SQL editor after deploying the Edge Functions (not a migration, because it
-- contains your project URL and a secret). Requires the pg_cron and pg_net extensions (Database → Extensions).
-- Replace <PROJECT_REF> and store the cron secret in Vault first:
--   select vault.create_secret('<same value as the CRON_SECRET function secret>', 'mailroom_cron_secret');

select cron.schedule(
  'mailroom-scheduler',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/scheduler',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'mailroom_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- To pause all background processing:   select cron.unschedule('mailroom-scheduler');
-- (The dashboard's "Pause AI" switch is the normal way to stop AI spend; this stops polling entirely.)
