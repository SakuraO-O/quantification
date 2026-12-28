-- A stock refresh hashes and serializes annual facts, prices and daily valuations.
-- Keep a bounded worker RPC budget below the Python client's 20-second read limit.
-- Scope this to the three service-only worker functions, retaining their ACLs,
-- search_path, revision checks, leases and transaction semantics.
-- https://supabase.com/docs/guides/database/postgres/timeouts#function-level
alter function public.data_input_hash(uuid) set statement_timeout = '15s';
alter function public.data_detail_inputs_v2(uuid) set statement_timeout = '15s';
alter function public.data_store_result_v2(uuid,text,jsonb,text,jsonb) set statement_timeout = '15s';
notify pgrst, 'reload schema';
