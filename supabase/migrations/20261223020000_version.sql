-- Tiny marker so it is possible to tell which database scripts have been applied.
create or replace function public.mushi_version()
returns int
language sql
immutable
set search_path = ''
as $$ select 3 $$;

revoke all on function public.mushi_version() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function public.mushi_version() to anon, authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';
