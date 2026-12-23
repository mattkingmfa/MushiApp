-- Mushi: shared free-time calendar for two players.
-- All data lives in a schema the public API cannot reach. The only way in is
-- the mushi_* functions below, and every one of them checks the passcode.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists mushi_private;
revoke all on schema mushi_private from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on schema mushi_private from anon, authenticated;
  end if;
end $$;

create table if not exists mushi_private.room (
  id          int primary key default 1 check (id = 1),
  pass_hash   text not null,
  wk_start    int not null default 540,   -- minutes after midnight, Mon-Fri
  wk_end      int not null default 1200,
  we_start    int not null default 540,   -- Sat-Sun
  we_end      int not null default 1200,
  created_at  timestamptz not null default now()
);

create table if not exists mushi_private.member (
  slot   int primary key check (slot in (1, 2)),
  name   text not null,
  emoji  text not null,
  color  text not null
);

create table if not exists mushi_private.block (
  id          uuid primary key default gen_random_uuid(),
  slot        int not null references mushi_private.member (slot) on delete cascade,
  kind        text not null check (kind in ('weekly', 'dated')),
  days        int[] not null default '{}',   -- weekly: 0 = Sunday .. 6 = Saturday
  start_date  date,                           -- dated: first day (weekly: optional bound)
  end_date    date,                           -- dated: last day  (weekly: optional bound)
  all_day     boolean not null default false,
  start_min   int not null default 0,
  end_min     int not null default 1440,
  label       text not null default '',
  emoji       text not null default '',
  updated_at  timestamptz not null default now(),
  check (start_min >= 0 and end_min <= 1440 and start_min < end_min)
);

create table if not exists mushi_private.skip (
  block_id  uuid not null references mushi_private.block (id) on delete cascade,
  day       date not null,
  primary key (block_id, day)
);

create table if not exists mushi_private.event (
  id     uuid primary key default gen_random_uuid(),
  title  text not null,
  emoji  text not null default '',
  day    date not null
);

create table if not exists mushi_private.fail (
  at timestamptz not null default now()
);

alter table mushi_private.room   enable row level security;
alter table mushi_private.member enable row level security;
alter table mushi_private.block  enable row level security;
alter table mushi_private.skip   enable row level security;
alter table mushi_private.event  enable row level security;
alter table mushi_private.fail   enable row level security;

-- Passcode check. Returns true when the passcode is right. Wrong guesses are
-- counted; after 25 in 15 minutes everything is refused until the window passes.
create or replace function mushi_private.check_pass(p_pass text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash  text;
  v_fails int;
begin
  delete from mushi_private.fail where at < now() - interval '1 day';
  select count(*) into v_fails from mushi_private.fail where at > now() - interval '15 minutes';
  if v_fails >= 25 then
    return 'locked';
  end if;
  select pass_hash into v_hash from mushi_private.room where id = 1;
  if v_hash is null then
    return 'not_set_up';
  end if;
  if p_pass is null or length(p_pass) > 200 or extensions.crypt(p_pass, v_hash) <> v_hash then
    insert into mushi_private.fail default values;
    return 'bad_pass';
  end if;
  return 'ok';
end $$;

create or replace function mushi_private.clean(p_text text, p_max int)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(btrim(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]<>]', '', 'g')), p_max)
$$;

create or replace function mushi_private.snapshot()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('wk_start', wk_start, 'wk_end', wk_end, 'we_start', we_start, 'we_end', we_end)
                 from mushi_private.room where id = 1),
    'members', coalesce((select jsonb_agg(jsonb_build_object('slot', slot, 'name', name, 'emoji', emoji, 'color', color) order by slot)
                         from mushi_private.member), '[]'::jsonb),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object(
                          'id', id, 'slot', slot, 'kind', kind, 'days', to_jsonb(days),
                          'start_date', start_date, 'end_date', end_date, 'all_day', all_day,
                          'start_min', start_min, 'end_min', end_min, 'label', label, 'emoji', emoji)
                          order by start_min, id)
                        from mushi_private.block), '[]'::jsonb),
    'skips', coalesce((select jsonb_agg(jsonb_build_object('block_id', block_id, 'day', day))
                       from mushi_private.skip where day > current_date - 30), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'emoji', emoji, 'day', day) order by day, id)
                        from mushi_private.event), '[]'::jsonb)
  )
$$;

-- ---------- Public API (every call takes the passcode) ----------

create or replace function public.mushi_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('ready', exists (select 1 from mushi_private.room))
$$;

-- First run only: sets the passcode and the two players. Refused once a room exists.
create or replace function public.mushi_setup(p_pass text, p_members jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  m jsonb;
  i int := 0;
begin
  if exists (select 1 from mushi_private.room) then
    return jsonb_build_object('error', 'already_set_up');
  end if;
  if p_pass is null or length(p_pass) < 8 or length(p_pass) > 200 then
    return jsonb_build_object('error', 'pass_too_short');
  end if;
  if p_members is null or jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members) <> 2 then
    return jsonb_build_object('error', 'invalid');
  end if;
  insert into mushi_private.room (id, pass_hash) values (1, extensions.crypt(p_pass, extensions.gen_salt('bf', 10)));
  for m in select * from jsonb_array_elements(p_members) loop
    i := i + 1;
    insert into mushi_private.member (slot, name, emoji, color)
    values (i,
            coalesce(nullif(mushi_private.clean(m->>'name', 20), ''), 'Player ' || i),
            coalesce(nullif(mushi_private.clean(m->>'emoji', 8), ''), '🐞'),
            coalesce(nullif(mushi_private.clean(m->>'color', 12), ''), 'grape'));
  end loop;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.mushi_load(p_pass text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v text := mushi_private.check_pass(p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  return mushi_private.snapshot();
end $$;

create or replace function public.mushi_save_member(p_pass text, p_slot int, p_name text, p_emoji text, p_color text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v text := mushi_private.check_pass(p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  if nullif(mushi_private.clean(p_name, 20), '') is null then return jsonb_build_object('error', 'invalid'); end if;
  update mushi_private.member
     set name = mushi_private.clean(p_name, 20),
         emoji = coalesce(nullif(mushi_private.clean(p_emoji, 8), ''), emoji),
         color = coalesce(nullif(mushi_private.clean(p_color, 12), ''), color)
   where slot = p_slot;
  if not found then return jsonb_build_object('error', 'invalid'); end if;
  return mushi_private.snapshot();
end $$;

create or replace function public.mushi_save_block(p_pass text, p_block jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v        text := mushi_private.check_pass(p_pass);
  v_id     uuid;
  v_slot   int;
  v_kind   text;
  v_days   int[];
  v_from   date;
  v_to     date;
  v_all    boolean;
  v_start  int;
  v_end    int;
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  begin
    v_id    := nullif(p_block->>'id', '')::uuid;
    v_slot  := (p_block->>'slot')::int;
    v_kind  := p_block->>'kind';
    v_all   := coalesce((p_block->>'all_day')::boolean, false);
    v_start := case when v_all then 0 else (p_block->>'start_min')::int end;
    v_end   := case when v_all then 1440 else (p_block->>'end_min')::int end;
    v_from  := nullif(p_block->>'start_date', '')::date;
    v_to    := nullif(p_block->>'end_date', '')::date;
    select coalesce(array_agg(distinct d::int order by d::int), '{}') into v_days
      from jsonb_array_elements_text(coalesce(p_block->'days', '[]'::jsonb)) as t(d);
  exception when others then
    return jsonb_build_object('error', 'invalid');
  end;
  if v_slot not in (1, 2) or v_kind not in ('weekly', 'dated')
     or v_start is null or v_end is null or v_start < 0 or v_end > 1440 or v_start >= v_end then
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_kind = 'weekly' and (cardinality(v_days) = 0 or exists (select 1 from unnest(v_days) d where d < 0 or d > 6)) then
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_kind = 'dated' then
    if v_from is null then return jsonb_build_object('error', 'invalid'); end if;
    v_to := coalesce(v_to, v_from);
    if v_to < v_from or v_to > v_from + 370 then return jsonb_build_object('error', 'invalid'); end if;
    v_days := '{}';
  end if;
  if v_id is null and (select count(*) from mushi_private.block) >= 400 then
    return jsonb_build_object('error', 'too_many');
  end if;
  if v_id is null then
    insert into mushi_private.block (slot, kind, days, start_date, end_date, all_day, start_min, end_min, label, emoji)
    values (v_slot, v_kind, v_days, v_from, v_to, v_all, v_start, v_end,
            mushi_private.clean(p_block->>'label', 30), mushi_private.clean(p_block->>'emoji', 8));
  else
    update mushi_private.block
       set slot = v_slot, kind = v_kind, days = v_days, start_date = v_from, end_date = v_to,
           all_day = v_all, start_min = v_start, end_min = v_end,
           label = mushi_private.clean(p_block->>'label', 30),
           emoji = mushi_private.clean(p_block->>'emoji', 8),
           updated_at = now()
     where id = v_id;
    if not found then return jsonb_build_object('error', 'gone'); end if;
  end if;
  return mushi_private.snapshot();
end $$;

create or replace function public.mushi_delete_block(p_pass text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v text := mushi_private.check_pass(p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  delete from mushi_private.block where id = p_id;
  return mushi_private.snapshot();
end $$;

-- Marks one date of a weekly block as "not happening" (or puts it back).
create or replace function public.mushi_set_skip(p_pass text, p_block uuid, p_day date, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v text := mushi_private.check_pass(p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  if p_on then
    if not exists (select 1 from mushi_private.block where id = p_block) then
      return jsonb_build_object('error', 'gone');
    end if;
    insert into mushi_private.skip (block_id, day) values (p_block, p_day) on conflict do nothing;
  else
    delete from mushi_private.skip where block_id = p_block and day = p_day;
  end if;
  delete from mushi_private.skip where day < current_date - 60;
  return mushi_private.snapshot();
end $$;

create or replace function public.mushi_save_event(p_pass text, p_event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       text := mushi_private.check_pass(p_pass);
  v_id    uuid;
  v_day   date;
  v_title text;
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  begin
    v_id  := nullif(p_event->>'id', '')::uuid;
    v_day := (p_event->>'day')::date;
  exception when others then
    return jsonb_build_object('error', 'invalid');
  end;
  v_title := mushi_private.clean(p_event->>'title', 40);
  if v_day is null or v_title = '' then return jsonb_build_object('error', 'invalid'); end if;
  if v_id is null then
    if (select count(*) from mushi_private.event) >= 100 then return jsonb_build_object('error', 'too_many'); end if;
    insert into mushi_private.event (title, emoji, day) values (v_title, mushi_private.clean(p_event->>'emoji', 8), v_day);
  else
    update mushi_private.event set title = v_title, emoji = mushi_private.clean(p_event->>'emoji', 8), day = v_day where id = v_id;
  end if;
  return mushi_private.snapshot();
end $$;

create or replace function public.mushi_delete_event(p_pass text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v text := mushi_private.check_pass(p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  delete from mushi_private.event where id = p_id;
  return mushi_private.snapshot();
end $$;

create or replace function public.mushi_save_settings(p_pass text, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v  text := mushi_private.check_pass(p_pass);
  a int; b int; c int; d int;
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  begin
    a := (p_settings->>'wk_start')::int; b := (p_settings->>'wk_end')::int;
    c := (p_settings->>'we_start')::int; d := (p_settings->>'we_end')::int;
  exception when others then
    return jsonb_build_object('error', 'invalid');
  end;
  if a is null or b is null or c is null or d is null
     or a < 0 or c < 0 or b > 1440 or d > 1440 or b - a < 60 or d - c < 60 then
    return jsonb_build_object('error', 'invalid');
  end if;
  update mushi_private.room set wk_start = a, wk_end = b, we_start = c, we_end = d where id = 1;
  return mushi_private.snapshot();
end $$;

create or replace function public.mushi_change_pass(p_pass text, p_new text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v text := mushi_private.check_pass(p_pass);
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  if p_new is null or length(p_new) < 8 or length(p_new) > 200 then
    return jsonb_build_object('error', 'pass_too_short');
  end if;
  update mushi_private.room set pass_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)) where id = 1;
  return jsonb_build_object('ok', true);
end $$;

-- Helper functions stay private; only the mushi_* API is callable from the app.
revoke all on all functions in schema mushi_private from public;
do $$
declare f text;
begin
  for f in
    select p.oid::regprocedure::text
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'mushi\_%'
  loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('grant execute on function %s to anon, authenticated', f);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all functions in schema mushi_private from anon, authenticated;
    revoke all on all tables in schema mushi_private from anon, authenticated;
  end if;
end $$;
