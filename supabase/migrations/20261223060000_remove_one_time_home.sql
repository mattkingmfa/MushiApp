-- The single-use entry point has done its job. Remove it completely.
drop function if exists public.mushi_once_home(text, jsonb);
drop table if exists mushi_private.once;
notify pgrst, 'reload schema';
