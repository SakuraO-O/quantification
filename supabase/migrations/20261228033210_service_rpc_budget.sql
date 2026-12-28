-- The REST authenticator defaults to 8 seconds. A service request must have
-- time to decode historical payloads before entering a function's own budget.
-- Keep this below the worker HTTP read window (60s); retain frontend budgets
-- and the inherited lock_timeout. This does not alter privileges or retries.
alter role service_role set statement_timeout = '45s';
notify pgrst, 'reload config';
