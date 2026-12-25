-- One-time tidy-up before first real use: takes every call/meetup request out of
-- the app. Rows are kept in a private archive table, so this can be undone.
-- Busy times, day shading, countdowns, players and settings are not touched.

create table if not exists mushi_private.request_archive (
  id           uuid primary key,
  row_data     jsonb not null,
  archived_at  timestamptz not null default now()
);
alter table mushi_private.request_archive enable row level security;

do $$
declare n int;
begin
  insert into mushi_private.applied (key, note) values ('clear-test-requests-1', 'done') on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return; end if;                       -- already handled once
  with gone as (delete from mushi_private.request returning *)
  insert into mushi_private.request_archive (id, row_data)
  select g.id, to_jsonb(g) from gone g on conflict (id) do nothing;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all tables in schema mushi_private from anon, authenticated;
  end if;
end $$;

-- Version marker: 6000 plus the number of requests archived by this script.
create or replace function public.mushi_version()
returns int
language sql
stable
security definer
set search_path = ''
as $$ select 6000 + count(*)::int from mushi_private.request_archive $$;

notify pgrst, 'reload schema';
