-- =====================================================================
--  Wustaad POS: daily backup to Google Drive (database side)
--  Run this ONCE, after schema.sql:
--  Dashboard → SQL Editor → New query → paste this file → Run.
--  Safe to run again: it keeps the existing secret.
--
--  The last query prints the BACKUP SECRET. Copy it into the Google
--  Apps Script (see backup/README.md). Anyone with this secret plus the
--  publishable key can download all shop data, so keep it private.
-- =====================================================================

-- A schema the Data API does not expose, so the secret can't be read through the app.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.backup_config (
  id     int primary key default 1 check (id = 1),
  secret text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
insert into private.backup_config (id) values (1) on conflict (id) do nothing;
revoke all on private.backup_config from public, anon, authenticated;

-- Returns one page of one table as a JSON array, ordered by its primary key.
-- Read-only. Only works with the correct secret.
create or replace function public.backup_export(
  p_secret text,
  p_table  text,
  p_offset int default 0,
  p_limit  int default 5000
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_source text;
  v_order  text;
  v_rows   jsonb;
begin
  if p_secret is null
     or not exists (select 1 from private.backup_config where id = 1 and secret = p_secret) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  -- Fixed list: nothing outside these tables can be read.
  case p_table
    when 'settings'           then v_source := 'public.settings';           v_order := 'id';
    when 'categories'         then v_source := 'public.categories';         v_order := 'id';
    when 'menu_items'         then v_source := 'public.menu_items';         v_order := 'id';
    when 'customers'          then v_source := 'public.customers';          v_order := 'phone';
    when 'reward_rules'       then v_source := 'public.reward_rules';       v_order := 'id';
    when 'orders'             then v_source := 'public.orders';             v_order := 'created_at, id';
    when 'order_items'        then v_source := 'public.order_items';        v_order := 'id';
    when 'reward_redemptions' then v_source := 'public.reward_redemptions'; v_order := 'id';
    when 'token_counters'     then v_source := 'public.token_counters';     v_order := 'business_date';
    when 'invoice_counters'   then v_source := 'public.invoice_counters';   v_order := 'fy';
    -- Staff rows also carry the login email, so logins can be re-created after a restore.
    when 'staff' then
      v_source := '(select s.*, u.email from public.staff s left join auth.users u on u.id = s.user_id)';
      v_order  := 'user_id';
    else
      raise exception 'Unknown table: %', p_table using errcode = '22023';
  end case;

  execute format(
    'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb)
       from (select * from %s t order by %s limit %s offset %s) t',
    v_source, v_order,
    least(greatest(coalesce(p_limit, 5000), 1), 10000),
    greatest(coalesce(p_offset, 0), 0))
  into v_rows;

  return v_rows;
end $$;

-- Called by the Google Apps Script with the publishable (anon) key.
revoke execute on function public.backup_export(text, text, int, int) from public, anon, authenticated;
grant  execute on function public.backup_export(text, text, int, int) to anon;

-- Copy this value into the Apps Script's BACKUP_SECRET property.
select secret as backup_secret from private.backup_config where id = 1;
