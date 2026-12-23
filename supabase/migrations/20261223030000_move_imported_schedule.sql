-- One-time fix: a schedule was imported onto the wrong player. This moves that
-- player's busy times and home pattern to the other player. It runs once only:
-- the marker row below stops it from ever running a second time.

create table if not exists mushi_private.applied (
  key   text primary key,
  note  text,
  at    timestamptz not null default now()
);
alter table mushi_private.applied enable row level security;

do $$
declare
  src int;
  dst int;
  n   int;
begin
  insert into mushi_private.applied (key, note) values ('move-imported-schedule-1', 'skipped') on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return; end if;                       -- already handled once
  -- The imported schedule is the only one with a home pattern, which marks the source player.
  if (select count(*) from mushi_private.member where home is not null) <> 1 then return; end if;
  select slot into src from mushi_private.member where home is not null;
  dst := 3 - src;
  update mushi_private.block set slot = dst, updated_at = now() where slot = src;
  update mushi_private.member set home = (select m.home from mushi_private.member m where m.slot = src) where slot = dst;
  update mushi_private.member set home = null where slot = src;
  update mushi_private.applied set note = 'moved' where key = 'move-imported-schedule-1';
end $$;

-- Version marker: 4 means the move happened, 40 means this script ran but found nothing to move.
create or replace function public.mushi_version()
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select case when exists (select 1 from mushi_private.applied where key = 'move-imported-schedule-1' and note = 'moved') then 4 else 40 end
$$;

revoke all on function public.mushi_version() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function public.mushi_version() to anon, authenticated;
    revoke all on all tables in schema mushi_private from anon, authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';
