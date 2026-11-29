-- Live configuration remains database-owned. Display rounding belongs to the UI.
create or replace function public.compute_portfolio_allocation()
returns jsonb language sql stable security invoker set search_path = '' as $$
with categories(category, ordinal) as (
  values ('海外'::text,1),('红利',2),('成长',3),('债券',4),('大宗商品',5),('现金',6)
), latest as (
  select distinct on (a.allocation_type,a.category) a.*
  from public.portfolio_allocations a join categories c using(category)
  order by a.allocation_type,a.category,a.version desc,a.data_date desc,a.created_at desc
), assembled as (
  select c.*,t.value target_ratio,a.value actual_amount,t.version target_version,
    a.version actual_version,t.created_at target_created_at,a.created_at actual_created_at
  from categories c
  left join latest t on t.category=c.category and t.allocation_type='target_ratio'
  left join latest a on a.category=c.category and a.allocation_type='actual_amount'
), validity as (
  select count(target_ratio)=6 and bool_and(target_ratio between 0 and 100 and target_ratio=round(target_ratio,1))
      and sum(target_ratio)=100 as target_valid,
    count(actual_amount)=6 and bool_and(actual_amount>=0 and actual_amount=round(actual_amount,2)
      and actual_amount::text not in ('NaN','Infinity','-Infinity')) and sum(actual_amount)>0 as actual_valid,
    sum(actual_amount) actual_total
  from assembled
), calculated as (
  select a.*,v.*,
    case when v.actual_valid then a.actual_amount/v.actual_total*100 end actual_ratio,
    case when v.target_valid and v.actual_valid then a.actual_amount/v.actual_total*100-a.target_ratio end deviation,
    case when v.target_valid and v.actual_valid then v.actual_total*a.target_ratio/100 end target_amount
  from assembled a cross join validity v
), rows as (
  select *,case when deviation is null then null when abs(deviation)<=2 then '均衡'
    when abs(deviation)<=5 then '关注' when deviation<0 then '明显低配' else '明显超配' end deviation_state,
    target_amount-actual_amount theoretical_adjustment_amount
  from calculated
), dates as (
  select max(data_date) filter(where allocation_type='target_ratio') target_data_date,
    max(data_date) filter(where allocation_type='actual_amount') actual_data_date
  from public.portfolio_allocations a join categories c using(category)
)
select jsonb_build_object(
  'status',case when v.target_valid and v.actual_valid then 'ready'
    when v.target_valid or v.actual_valid then 'partial' else 'unconfigured' end,
  'target_data_date',case when v.target_valid then d.target_data_date end,
  'actual_data_date',case when v.actual_valid then d.actual_data_date end,
  'rows',(select jsonb_agg(jsonb_build_object(
    'category',category,
    'target_ratio',case when target_valid then target_ratio end,
    'actual_amount',case when actual_valid then actual_amount end,
    'actual_ratio',actual_ratio,'deviation',deviation,'deviation_state',deviation_state,
    'target_amount',target_amount,'theoretical_adjustment_amount',theoretical_adjustment_amount
  ) order by ordinal) from rows),
  -- Retained for older snapshot consumers; the current page does not render a summary.
  'summary',case when v.target_valid and v.actual_valid then jsonb_build_object(
    'total_amount',v.actual_total,
    'text',(select format('%s实际占比%s%%，较目标高%s个百分点；%s低配%s个百分点。',
      (select category from rows order by deviation desc,ordinal limit 1),
      to_char((select actual_ratio from rows order by deviation desc,ordinal limit 1),'FM999990.0'),
      to_char((select deviation from rows order by deviation desc,ordinal limit 1),'FM999990.0'),
      (select category from rows order by deviation,ordinal limit 1),
      to_char(abs((select deviation from rows order by deviation,ordinal limit 1)),'FM999990.0')))
  ) end,
  'updated_at',(select greatest(max(target_created_at),max(actual_created_at)) from assembled),
  'data_date',greatest(case when v.target_valid then d.target_data_date end,case when v.actual_valid then d.actual_data_date end),
  'versions',jsonb_build_object('target_ratio',(select max(target_version) from assembled),
    'actual_amount',(select max(actual_version) from assembled))
) from validity v cross join dates d;
$$;

-- Validate the complete batch before inserting any category. Preserve the integer
-- return contract for older callers; the new API calls the transactional wrapper.
create or replace function public.save_portfolio_allocation(
  p_allocation_type text,p_data_date date,p_values jsonb,p_created_by uuid
) returns integer language plpgsql security invoker set search_path = '' as $$
declare v_version integer; v_count integer; v_distinct integer; v_total numeric;
begin
  if p_allocation_type is null or p_allocation_type not in ('target_ratio','actual_amount')
    or p_data_date is null or p_created_by is null or jsonb_typeof(p_values) is distinct from 'array' then
    raise exception 'invalid_portfolio_payload' using errcode='22023';
  end if;
  if jsonb_array_length(p_values)<>6 or exists(
    select 1 from jsonb_array_elements(p_values) x
    where jsonb_typeof(x) is distinct from 'object' or jsonb_typeof(x->'value') is distinct from 'number'
      or x->>'category' is null or x->>'category' not in ('海外','红利','成长','债券','大宗商品','现金')
  ) then raise exception 'invalid_portfolio_categories_or_values' using errcode='22023'; end if;
  select count(*),count(distinct x->>'category'),sum((x->>'value')::numeric)
    into v_count,v_distinct,v_total from jsonb_array_elements(p_values) x;
  if v_count<>6 or v_distinct<>6 or exists(
    select 1 from jsonb_array_elements(p_values) x where (x->>'value')::numeric<0
      or (x->>'value')::numeric<>round((x->>'value')::numeric,case when p_allocation_type='target_ratio' then 1 else 2 end)
      or (p_allocation_type='target_ratio' and (x->>'value')::numeric>100)
  ) then raise exception 'invalid_portfolio_categories_or_values' using errcode='22023'; end if;
  if p_allocation_type='target_ratio' and v_total<>100 then
    raise exception 'target_ratio_must_total_100' using errcode='22023'; end if;
  if p_allocation_type='actual_amount' and v_total<=0 then
    raise exception 'actual_amount_must_not_be_all_zero' using errcode='22023'; end if;
  -- Both editors share one short lock so a returned pair cannot mix concurrent saves.
  perform pg_advisory_xact_lock(hashtextextended('portfolio_configuration',0));
  select coalesce(max(version),0)+1 into v_version from public.portfolio_allocations where allocation_type=p_allocation_type;
  insert into public.portfolio_allocations(allocation_type,category,data_date,value,version,created_by)
    select p_allocation_type,x->>'category',p_data_date,(x->>'value')::numeric,v_version,p_created_by
    from jsonb_array_elements(p_values) x;
  return v_version;
end;
$$;

create or replace function public.save_portfolio_allocation_and_compute(
  p_allocation_type text,p_data_date date,p_values jsonb,p_created_by uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_version integer; v_allocation jsonb;
begin
  v_version:=public.save_portfolio_allocation(p_allocation_type,p_data_date,p_values,p_created_by);
  v_allocation:=public.compute_portfolio_allocation();
  if v_allocation is null then raise exception 'allocation_compute_failed'; end if;
  return jsonb_build_object('allocation_type',p_allocation_type,'data_date',p_data_date,
    'version',v_version,'allocation',v_allocation);
end;
$$;

revoke all on function public.compute_portfolio_allocation() from public,anon,authenticated;
grant execute on function public.compute_portfolio_allocation() to service_role;
revoke all on function public.save_portfolio_allocation(text,date,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.save_portfolio_allocation(text,date,jsonb,uuid) to service_role;
revoke all on function public.save_portfolio_allocation_and_compute(text,date,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.save_portfolio_allocation_and_compute(text,date,jsonb,uuid) to service_role;
