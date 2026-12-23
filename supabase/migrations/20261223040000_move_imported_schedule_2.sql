-- One-time fix, second try. The first try looked for a home pattern to tell which
-- player received the imported schedule, and there was none. This one looks for
-- weekly times that have both a first and a last date: only an imported schedule
-- has those. It moves that player's busy times to the other player, once.

do $$
declare
  src int;
  dst int;
  n   int;
begin
  insert into mushi_private.applied (key, note) values ('move-imported-schedule-2', 'skipped') on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return; end if;                       -- already handled once
  if (select count(distinct slot) from mushi_private.block
       where kind = 'weekly' and start_date is not null and end_date is not null) <> 1 then
    return;
  end if;
  select distinct slot into src from mushi_private.block
   where kind = 'weekly' and start_date is not null and end_date is not null;
  dst := 3 - src;
  update mushi_private.block set slot = dst, updated_at = now() where slot = src;
  if (select home from mushi_private.member where slot = src) is not null
     and (select home from mushi_private.member where slot = dst) is null then
    update mushi_private.member set home = (select m.home from mushi_private.member m where m.slot = src) where slot = dst;
    update mushi_private.member set home = null where slot = src;
  end if;
  update mushi_private.applied set note = 'moved' where key = 'move-imported-schedule-2';
end $$;

-- Version marker: 5 means the move happened, 50 means there was nothing to move.
create or replace function public.mushi_version()
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select case when exists (select 1 from mushi_private.applied where note = 'moved') then 5 else 50 end
$$;

notify pgrst, 'reload schema';
