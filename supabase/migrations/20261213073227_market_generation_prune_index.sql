-- Generation cleanup is scoped to an object; avoid scanning the cross-object date index.
create index data_market_object_generation on public.data_market_rows(security_id,generation);
