-- Expire from the live index at seven days. The read RPC enforces the deadline
-- even if the purge worker is delayed. Deleting a find cascades to its preview.
create extension if not exists pg_cron;
select cron.schedule('komisio-expire-finds', '*/10 * * * *',
  $$delete from komisio_private.finds where observed_at <= now() - interval '168 hours'$$);
