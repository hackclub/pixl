-- Player order creation and the Hackatime sweep must hold the same lock
-- through their transactions. An order admitted first is visible to the
-- sweep, and an order starting later sees the committed ban.
create or replace function public.lock_player_shop_orders(p_user_id uuid)
returns void language sql as $$
  select pg_advisory_xact_lock(hashtextextended('pixl:shop-orders:' || p_user_id::text, 0));
$$;

create or replace function public.can_create_shop_order(p_user_id uuid)
returns boolean language plpgsql volatile as $$
begin
  perform public.lock_player_shop_orders(p_user_id);
  return not exists (
    select 1 from public.bans where user_id = p_user_id
      and lifted_at is null and (expires_at is null or expires_at > statement_timestamp())
  );
end;
$$;
