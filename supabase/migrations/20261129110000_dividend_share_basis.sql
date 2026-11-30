-- Evidence of the share-count basis used by a dividend amount. Never infer this
-- from the cash-adjusted price factor or the announcement year.
alter table public.dividend_events add column if not exists share_basis_date date;
comment on column public.dividend_events.share_basis_date is
  'Verified date whose outstanding-share basis the per-share cash amount uses; only later effective bonus/transfer actions translate this amount.';
