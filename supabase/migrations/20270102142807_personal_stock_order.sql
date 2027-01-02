-- The authenticated Edge function supplies the account ID. The ordered
-- symbols are personal settings and do not affect the published snapshot.
create table public.personal_stock_order (
 user_id uuid primary key references auth.users(id) on delete cascade,
 symbols text[] not null,
 revision integer not null check (revision > 0),
 updated_at timestamptz not null default now()
);
alter table public.personal_stock_order enable row level security;
revoke all on public.personal_stock_order from public, anon, authenticated, service_role;

create function public.personal_stock_order_get(p_user uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(
  (select jsonb_build_object('symbols',symbols,'revision',revision)
   from public.personal_stock_order where user_id=p_user),
  '{"symbols":[],"revision":0}'::jsonb)
$$;

create function public.personal_stock_order_save(p_user uuid,p_symbols text[],p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved public.personal_stock_order;
begin
 if p_user is null or p_revision is null or p_revision < 0 or p_symbols is null
  or cardinality(p_symbols)>1000
  or exists(select 1 from unnest(p_symbols) x where x is null or x !~ '^(sh|sz|bj)[0-9]{6}$')
  or cardinality(p_symbols)<>(select count(distinct x) from unnest(p_symbols) x)
 then raise exception 'invalid_stock_order'; end if;

 if cardinality(p_symbols)>0 and not exists(
  select 1 from public.dashboard_publication_state s
  join public.dashboard_publication_checks c on c.check_id=s.current_check_id
  join public.dashboard_versions v on v.dashboard_version_id=c.dashboard_version_id
  where s.singleton and v.is_complete and p_symbols <@ array(
   select asset->>'symbol' from jsonb_array_elements(v.payload->'assets') asset
   where asset->>'asset_type'='股票'))
 then raise exception 'stock_order_assets_changed'; end if;

 if p_revision=0 then
  insert into public.personal_stock_order(user_id,symbols,revision)
   values(p_user,p_symbols,1) on conflict(user_id) do nothing returning * into saved;
 else
  update public.personal_stock_order
   set symbols=p_symbols,revision=revision+1,updated_at=now()
   where user_id=p_user and revision=p_revision returning * into saved;
 end if;
 if saved.user_id is null then raise exception 'stock_order_changed'; end if;
 return jsonb_build_object('symbols',saved.symbols,'revision',saved.revision);
end $$;

revoke all on function public.personal_stock_order_get(uuid),
 public.personal_stock_order_save(uuid,text[],integer) from public, anon, authenticated;
grant execute on function public.personal_stock_order_get(uuid),
 public.personal_stock_order_save(uuid,text[],integer) to service_role;
