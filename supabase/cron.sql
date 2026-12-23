-- Runs ZernFlow's scheduler every minute from Supabase, so it works on
-- Vercel's free plan (whose own cron jobs are too infrequent for this).
-- Delay nodes, "no reply" timeouts, sequences and broadcasts need it.
--
-- 1. Replace YOUR-APP-URL and YOUR-CRON-SECRET below (same value as the
--    CRON_SECRET environment variable of the deployment).
-- 2. Run this file once in the Supabase SQL editor.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'zernflow-scheduler',
  '* * * * *',
  $$
  select net.http_get(
    url := 'https://YOUR-APP-URL/api/cron/jobs',
    headers := jsonb_build_object('Authorization', 'Bearer YOUR-CRON-SECRET'),
    timeout_milliseconds := 55000
  );
  $$
);

-- To stop it: select cron.unschedule('zernflow-scheduler');
