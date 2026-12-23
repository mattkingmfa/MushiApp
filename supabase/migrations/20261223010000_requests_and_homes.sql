-- Mushi, part 2: call/meetup requests between the two players, and an optional
-- "which home tonight" pattern per player. Safe to run more than once.

alter table mushi_private.member add column if not exists home jsonb;

create table if not exists mushi_private.request (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('call', 'meetup')),
  day          date not null,
  start_min    int not null,
  end_min      int not null,
  created_by   int not null check (created_by in (1, 2)),
  proposed_by  int not null check (proposed_by in (1, 2)),   -- who suggested the current time
  status       text not null default 'pending' check (status in ('pending', 'agreed', 'declined', 'cancelled')),
  notify       int check (notify in (1, 2)),                 -- player who has not seen the answer yet
  updated_at   timestamptz not null default now(),
  check (start_min >= 0 and end_min <= 1440 and start_min < end_min)
);
alter table mushi_private.request enable row level security;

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
    'members', coalesce((select jsonb_agg(jsonb_build_object('slot', slot, 'name', name, 'emoji', emoji, 'color', color, 'home', home) order by slot)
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
                        from mushi_private.event), '[]'::jsonb),
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
                            'id', id, 'kind', kind, 'day', day, 'start_min', start_min, 'end_min', end_min,
                            'created_by', created_by, 'proposed_by', proposed_by, 'status', status, 'notify', notify)
                            order by day, start_min, id)
                          from mushi_private.request
                         where day >= current_date - 1
                           and (status in ('pending', 'agreed') or notify is not null)), '[]'::jsonb)
  )
$$;

-- Home pattern: two labels, a start date, a repeating string of A/B (one letter per
-- night), and one-off changes. Pass null to remove it.
create or replace function public.mushi_save_home(p_pass text, p_slot int, p_home jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       text := mushi_private.check_pass(p_pass);
  v_a     text;
  v_b     text;
  v_anc   date;
  v_pat   text;
  v_ex    jsonb := '{}'::jsonb;
  k       text;
  val     text;
  n       int := 0;
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  if p_slot not in (1, 2) then return jsonb_build_object('error', 'invalid'); end if;
  if p_home is null or jsonb_typeof(p_home) <> 'object' then
    update mushi_private.member set home = null where slot = p_slot;
    return mushi_private.snapshot();
  end if;
  begin
    v_a   := mushi_private.clean(p_home->>'a', 12);
    v_b   := mushi_private.clean(p_home->>'b', 12);
    v_anc := (p_home->>'anchor')::date;
    v_pat := p_home->>'pattern';
    if jsonb_typeof(coalesce(p_home->'exceptions', '{}'::jsonb)) = 'object' then
      for k, val in select * from jsonb_each_text(coalesce(p_home->'exceptions', '{}'::jsonb)) loop
        n := n + 1;
        if n > 400 or val not in ('A', 'B') then return jsonb_build_object('error', 'invalid'); end if;
        v_ex := v_ex || jsonb_build_object(to_char(k::date, 'YYYY-MM-DD'), val);
      end loop;
    end if;
  exception when others then
    return jsonb_build_object('error', 'invalid');
  end;
  if v_a = '' or v_b = '' or v_anc is null or v_pat is null or v_pat !~ '^[AB]{2,28}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  update mushi_private.member
     set home = jsonb_build_object('a', v_a, 'b', v_b, 'anchor', to_char(v_anc, 'YYYY-MM-DD'), 'pattern', v_pat, 'exceptions', v_ex)
   where slot = p_slot;
  return mushi_private.snapshot();
end $$;

-- A player suggests a call or meetup. No free text: only what, which day, and when.
create or replace function public.mushi_request_send(p_pass text, p_slot int, p_req jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       text := mushi_private.check_pass(p_pass);
  v_kind  text;
  v_day   date;
  v_s     int;
  v_e     int;
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  begin
    v_kind := p_req->>'kind'; v_day := (p_req->>'day')::date;
    v_s := (p_req->>'start_min')::int; v_e := (p_req->>'end_min')::int;
  exception when others then
    return jsonb_build_object('error', 'invalid');
  end;
  if p_slot not in (1, 2) or v_kind not in ('call', 'meetup') or v_day is null
     or v_s is null or v_e is null or v_s < 0 or v_e > 1440 or v_s >= v_e
     or v_day < current_date - 1 or v_day > current_date + 370 then
    return jsonb_build_object('error', 'invalid');
  end if;
  delete from mushi_private.request where day < current_date - 2;
  if (select count(*) from mushi_private.request where status = 'pending') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into mushi_private.request (kind, day, start_min, end_min, created_by, proposed_by)
  values (v_kind, v_day, v_s, v_e, p_slot, p_slot);
  return mushi_private.snapshot();
end $$;

-- agree / counter / decline: only the player who did NOT suggest the current time.
-- cancel: either player, on a pending or agreed request. seen: clears the "new answer" flag.
create or replace function public.mushi_request_act(p_pass text, p_slot int, p_id uuid, p_action text, p_req jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       text := mushi_private.check_pass(p_pass);
  r       mushi_private.request%rowtype;
  v_other int;
  v_kind  text;
  v_day   date;
  v_s     int;
  v_e     int;
begin
  if v <> 'ok' then return jsonb_build_object('error', v); end if;
  if p_slot not in (1, 2) then return jsonb_build_object('error', 'invalid'); end if;
  v_other := 3 - p_slot;
  select * into r from mushi_private.request where id = p_id for update;
  if not found then return jsonb_build_object('error', 'gone'); end if;

  if p_action = 'seen' then
    update mushi_private.request set notify = null where id = p_id and notify = p_slot;
    delete from mushi_private.request where id = p_id and status in ('declined', 'cancelled') and notify is null;
  elsif p_action = 'cancel' then
    if r.status not in ('pending', 'agreed') then return jsonb_build_object('error', 'changed'); end if;
    update mushi_private.request set status = 'cancelled', notify = v_other, updated_at = now() where id = p_id;
  elsif p_action in ('agree', 'decline', 'counter') then
    if r.status <> 'pending' or r.proposed_by = p_slot then return jsonb_build_object('error', 'changed'); end if;
    if p_action = 'agree' then
      update mushi_private.request set status = 'agreed', notify = v_other, updated_at = now() where id = p_id;
    elsif p_action = 'decline' then
      update mushi_private.request set status = 'declined', notify = v_other, updated_at = now() where id = p_id;
    else
      begin
        v_kind := coalesce(p_req->>'kind', r.kind); v_day := (p_req->>'day')::date;
        v_s := (p_req->>'start_min')::int; v_e := (p_req->>'end_min')::int;
      exception when others then
        return jsonb_build_object('error', 'invalid');
      end;
      if v_kind not in ('call', 'meetup') or v_day is null or v_s is null or v_e is null
         or v_s < 0 or v_e > 1440 or v_s >= v_e or v_day < current_date - 1 or v_day > current_date + 370 then
        return jsonb_build_object('error', 'invalid');
      end if;
      update mushi_private.request
         set kind = v_kind, day = v_day, start_min = v_s, end_min = v_e, proposed_by = p_slot, notify = null, updated_at = now()
       where id = p_id;
    end if;
  else
    return jsonb_build_object('error', 'invalid');
  end if;
  return mushi_private.snapshot();
end $$;

-- Same lock-down as part 1, applied again so the new functions are covered.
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

-- Tell the API layer to notice the new functions right away.
notify pgrst, 'reload schema';
