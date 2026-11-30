-- Run this in Supabase Dashboard → SQL Editor, after 19-sale-bilty.sql.
-- Udhaar needs the customer's phone number. When a bill leaves a balance and
-- the customer has no number saved, the New Sale screen asks for it and saves
-- it here. Staff cannot change customers directly, so this function lets them
-- fill in a missing number only: a number already saved is never changed by
-- staff (only the owner can change it). Safe to re-run.

create or replace function public.shop_set_party_phone(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_party uuid := nullif(p->>'party_id', '')::uuid;
  v_phone text := regexp_replace(coalesce(p->>'phone', ''), '\D', '', 'g');
  v_saved text;
begin
  perform public.app_require_role(array['owner', 'staff']);

  if v_phone !~ '^\d{10}$' then
    raise exception 'The phone number should have 10 digits.';
  end if;

  select phone into v_saved from public.shop_parties where id = v_party for update;
  if not found then
    raise exception 'This customer was not found.';
  end if;

  if coalesce(v_saved, '') <> '' and v_saved <> v_phone and public.app_role() <> 'owner' then
    raise exception 'This customer already has a phone number. Only the owner can change it.' using errcode = '42501';
  end if;

  update public.shop_parties set phone = v_phone where id = v_party;

  return jsonb_build_object('id', v_party, 'phone', v_phone);
end;
$$;

revoke execute on function public.shop_set_party_phone(jsonb) from public;
grant execute on function public.shop_set_party_phone(jsonb) to anon, authenticated;
