-- Historical model reads and atomic saves can exceed 15 seconds under load.
-- Keep the server limit bounded at 30 seconds, within the worker's 60-second
-- HTTP read window. No automatic replay of timed-out writes is introduced.
alter function public.data_input_hash(uuid) set statement_timeout = '30s';
alter function public.data_detail_inputs_v2(uuid) set statement_timeout = '30s';
alter function public.data_store_result_v2(uuid,text,jsonb,text,jsonb) set statement_timeout = '30s';
notify pgrst, 'reload schema';
