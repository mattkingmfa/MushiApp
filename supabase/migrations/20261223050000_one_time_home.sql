-- Temporary, single-use entry point for setting one player's home pattern without
-- putting the pattern itself in this repository. It accepts one call that presents
-- the matching key (only the key's fingerprint is stored here), then stops working.
-- A later script removes it completely.

create table if not exists mushi_private.once (
  key_hash  text primary key,
  purpose   text not null,
  expires   timestamptz not null
);
alter table mushi_private.once enable row level security;

insert into mushi_private.once (key_hash, purpose, expires)
values ('fad9be819eb0c7d7ed45b7348f72f0ac95ee44e0628dddff23705ab621dcef46', 'home', now() + interval '2 hours')
on conflict do nothing;

create or replace function public.mushi_once_home(p_key text, p_home jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash  text;
  v_slot  int;
  v_a     text;
  v_b     text;
  v_anc   date;
  v_pat   text;
  v_ex    jsonb := '{}'::jsonb;
  k       text;
  val     text;
  n       int := 0;
begin
  if p_key is null or length(p_key) <> 64 then return jsonb_build_object('error', 'no'); end if;
  v_hash := encode(extensions.digest(p_key, 'sha256'), 'hex');
  if not exists (select 1 from mushi_private.once where key_hash = v_hash and purpose = 'home' and expires > now()) then
    return jsonb_build_object('error', 'no');
  end if;
  -- Target: the player who holds the imported schedule (weekly times with a first and last date).
  if (select count(distinct slot) from mushi_private.block
       where kind = 'weekly' and start_date is not null and end_date is not null) <> 1 then
    return jsonb_build_object('error', 'no_target');
  end if;
  select distinct slot into v_slot from mushi_private.block
   where kind = 'weekly' and start_date is not null and end_date is not null;
  begin
    v_a   := mushi_private.clean(p_home->>'a', 12);
    v_b   := mushi_private.clean(p_home->>'b', 12);
    v_anc := (p_home->>'anchor')::date;
    v_pat := p_home->>'pattern';
    for k, val in select * from jsonb_each_text(coalesce(p_home->'exceptions', '{}'::jsonb)) loop
      n := n + 1;
      if n > 400 or val not in ('A', 'B') then return jsonb_build_object('error', 'invalid'); end if;
      v_ex := v_ex || jsonb_build_object(to_char(k::date, 'YYYY-MM-DD'), val);
    end loop;
  exception when others then
    return jsonb_build_object('error', 'invalid');
  end;
  if v_a = '' or v_b = '' or v_anc is null or v_pat is null or v_pat !~ '^[AB]{2,28}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  update mushi_private.member
     set home = jsonb_build_object('a', v_a, 'b', v_b, 'anchor', to_char(v_anc, 'YYYY-MM-DD'), 'pattern', v_pat, 'exceptions', v_ex)
   where slot = v_slot;
  delete from mushi_private.once where key_hash = v_hash;      -- used up
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.mushi_once_home(text, jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function public.mushi_once_home(text, jsonb) to anon, authenticated;
    revoke all on all tables in schema mushi_private from anon, authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';
