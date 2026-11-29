-- Run this in Supabase Dashboard → SQL Editor, after 18-bill-number-skip-used.sql.
-- Bilty (transport) on sale bills: which transport the goods went by, the
-- bilty / LR number, its date and a photo of the bilty. Owner and staff can
-- add or change it on any saved sale bill, at any time (the bilty usually
-- comes after the goods are sent). Safe to re-run.

alter table public.shop_invoices add column if not exists bilty_no text not null default '';
alter table public.shop_invoices add column if not exists transport_name text not null default '';
alter table public.shop_invoices add column if not exists bilty_date date;
alter table public.shop_invoices add column if not exists bilty_photo_url text;

-- Finding a bill by its bilty number.
create index if not exists shop_invoices_bilty_no_idx on public.shop_invoices (lower(bilty_no)) where bilty_no <> '';

create or replace function public.shop_set_sale_bilty(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := public.app_user_id();
  v_client uuid := nullif(p->>'client_id', '')::uuid;
  v_bilty text := left(btrim(coalesce(p->>'bilty_no', '')), 60);
  v_transport text := left(btrim(coalesce(p->>'transport_name', '')), 120);
  v_date date := nullif(p->>'bilty_date', '')::date;
  v_photo text := nullif(btrim(coalesce(p->>'bilty_photo_url', '')), '');
  v_invoice public.shop_invoices%rowtype;
begin
  perform public.app_require_role(array['owner', 'staff']);

  select * into v_invoice from public.shop_invoices where client_id = v_client for update;
  if not found then
    raise exception 'This bill was not found. It may still be waiting to upload.';
  end if;
  if v_invoice.bill_type <> 'sale' then
    raise exception 'A bilty can only be added to a sale bill.';
  end if;

  -- Who did it, for the audit log.
  perform set_config('app.user_id', coalesce(v_user::text, ''), true);

  -- Everything empty: the bilty is taken off the bill.
  update public.shop_invoices
     set bilty_no = v_bilty,
         transport_name = v_transport,
         bilty_date = case when v_bilty = '' and v_transport = '' then null else v_date end,
         bilty_photo_url = case when v_bilty = '' and v_transport = '' then null else v_photo end,
         updated_by = v_user
   where id = v_invoice.id;

  return jsonb_build_object('id', v_invoice.id, 'bilty_no', v_bilty, 'transport_name', v_transport);
end;
$$;

revoke execute on function public.shop_set_sale_bilty(jsonb) from public;
grant execute on function public.shop_set_sale_bilty(jsonb) to anon, authenticated;
