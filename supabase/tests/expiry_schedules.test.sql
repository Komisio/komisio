begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

select is((select count(*) from cron.job
  where jobname = 'komisio-expire-finds' and active
    and database = current_database() and schedule = '*/10 * * * *'
    and command like '%delete from komisio_private.finds%168 hours%'),
  1::bigint, 'One active job expires seven-day-old finds every ten minutes');

select is((select count(*) from cron.job
  where jobname = 'komisio-derived-expiry' and active
    and database = current_database() and schedule = '35 2 * * *'
    and command like '%delete from komisio_private.market_contributions%'
    and command like '%delete from komisio_private.item_image_vectors%'),
  1::bigint, 'One active job cleans up expired market contributions and stale image vectors daily');

select * from finish();
rollback;
