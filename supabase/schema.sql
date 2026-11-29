-- Mois Sans – schéma Supabase. À coller tel quel dans « SQL Editor » puis « Run ».
-- Peut être relancé sans danger (idempotent).

-- ========== Tables ==========
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  name       text not null default 'Anonyme' check (char_length(name) between 1 and 30),
  state      jsonb check (state is null or pg_column_size(state) < 500000),
  start_date timestamptz,
  best       numeric not null default 0,
  saved      numeric not null default 0,
  items      numeric not null default 0,
  mode       text,
  updated_at timestamptz not null default now()
);

create table if not exists public.groups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 40),
  code       text not null unique,
  owner      uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id  uuid not null references public.groups(id) on delete cascade,
  user_id   uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.group_messages (
  id         bigint generated always as identity primary key,
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  text       text not null check (char_length(text) between 1 and 280),
  created_at timestamptz not null default now()
);
create index if not exists group_members_user_idx on public.group_members(user_id);
create index if not exists group_messages_group_idx on public.group_messages(group_id, created_at desc);

-- ========== Sécurité (RLS) ==========
-- Chacun ne peut lire que SON profil. Tout le reste passe par les fonctions ci-dessous.
alter table public.profiles       enable row level security;
alter table public.groups         enable row level security;
alter table public.group_members  enable row level security;
alter table public.group_messages enable row level security;

drop policy if exists "profil: lecture du sien" on public.profiles;
create policy "profil: lecture du sien" on public.profiles for select to authenticated using (id = auth.uid());
-- Aucune policy d'écriture : les écritures passent par save_profile().

-- ========== Création automatique du profil ==========
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, name)
  values (new.id, coalesce(nullif(left(trim(new.raw_user_meta_data->>'name'), 30), ''), 'Anonyme'))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ========== Fonctions ==========
create or replace function public.save_profile(
  p_name text, p_state jsonb, p_start timestamptz, p_best numeric, p_saved numeric, p_items numeric, p_mode text
) returns void language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Non connecté'; end if;
  insert into profiles(id, name) values (uid, 'Anonyme') on conflict (id) do nothing;
  update profiles set
    name = coalesce(nullif(left(trim(coalesce(p_name, '')), 30), ''), name),
    state = p_state,
    start_date = p_start,
    best = greatest(0, least(coalesce(p_best, 0), 100000)),
    saved = greatest(0, least(coalesce(p_saved, 0), 10000000)),
    items = greatest(0, least(coalesce(p_items, 0), 10000000)),
    mode = case when p_mode in ('sucre', 'malbouffe', 'both') then p_mode else null end,
    updated_at = now()
  where id = uid;
end $$;

create or replace function public.create_group(p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); gid uuid; c text; i int;
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
  if uid is null then raise exception 'Non connecté'; end if;
  p_name := left(trim(coalesce(p_name, '')), 40);
  if p_name = '' then raise exception 'Donne un nom au groupe'; end if;
  if (select count(*) from group_members where user_id = uid) >= 10 then
    raise exception 'Limite de 10 groupes atteinte';
  end if;
  loop
    c := '';
    for i in 1..6 loop c := c || substr(alphabet, 1 + floor(random() * 32)::int, 1); end loop;
    exit when not exists (select 1 from groups where code = c);
  end loop;
  insert into groups(name, code, owner) values (p_name, c, uid) returning id into gid;
  insert into group_members(group_id, user_id) values (gid, uid);
  return jsonb_build_object('id', gid, 'code', c);
end $$;

create or replace function public.join_group(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); g groups;
begin
  if uid is null then raise exception 'Non connecté'; end if;
  select * into g from groups where code = upper(trim(coalesce(p_code, '')));
  if not found then raise exception 'Code introuvable'; end if;
  if not exists (select 1 from group_members where group_id = g.id and user_id = uid) then
    if (select count(*) from group_members where group_id = g.id) >= 50 then raise exception 'Ce groupe est complet'; end if;
    if (select count(*) from group_members where user_id = uid) >= 10 then raise exception 'Limite de 10 groupes atteinte'; end if;
    insert into group_members(group_id, user_id) values (g.id, uid);
  end if;
  return jsonb_build_object('id', g.id, 'name', g.name);
end $$;

create or replace function public._leave(p_user uuid, p_group uuid) returns void
language plpgsql security definer set search_path = public as $$
declare nxt uuid;
begin
  delete from group_members where group_id = p_group and user_id = p_user;
  select user_id into nxt from group_members where group_id = p_group order by joined_at limit 1;
  if nxt is null then
    delete from groups where id = p_group;
  else
    update groups set owner = nxt where id = p_group and owner is distinct from nxt and (owner is null or owner = p_user);
  end if;
end $$;

create or replace function public.leave_group(p_group uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Non connecté'; end if;
  perform public._leave(auth.uid(), p_group);
end $$;

create or replace function public.post_message(p_group uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); t text := left(trim(coalesce(p_text, '')), 280);
begin
  if uid is null then raise exception 'Non connecté'; end if;
  if not exists (select 1 from group_members where group_id = p_group and user_id = uid) then raise exception 'Groupe introuvable'; end if;
  if t = '' then raise exception 'Message vide'; end if;
  insert into group_messages(group_id, user_id, text) values (p_group, uid, t);
end $$;

create or replace function public.get_my_groups() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Non connecté'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', g.id, 'name', g.name, 'code', g.code, 'owner', coalesce(g.owner = uid, false),
      'members', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', m.user_id, 'name', p.name, 'me', m.user_id = uid, 'startDate', p.start_date,
          'best', p.best, 'saved', p.saved, 'items', p.items, 'mode', p.mode) order by m.joined_at), '[]'::jsonb)
        from group_members m join profiles p on p.id = m.user_id where m.group_id = g.id),
      'messages', (
        select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'text', r.text, 't', r.created_at) order by r.created_at), '[]'::jsonb)
        from (select gm.id, p.name, gm.text, gm.created_at
              from group_messages gm join profiles p on p.id = gm.user_id
              where gm.group_id = g.id order by gm.created_at desc limit 50) r)
    ) order by g.created_at)
    from groups g where exists (select 1 from group_members x where x.group_id = g.id and x.user_id = uid)
  ), '[]'::jsonb);
end $$;

create or replace function public.delete_account() returns void
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid := auth.uid(); r record;
begin
  if uid is null then raise exception 'Non connecté'; end if;
  for r in select group_id from group_members where user_id = uid loop
    perform public._leave(uid, r.group_id);
  end loop;
  delete from auth.users where id = uid;
end $$;

-- ========== Droits d'exécution ==========
revoke execute on function public.save_profile(text, jsonb, timestamptz, numeric, numeric, numeric, text) from public, anon;
revoke execute on function public.create_group(text)   from public, anon;
revoke execute on function public.join_group(text)     from public, anon;
revoke execute on function public.leave_group(uuid)    from public, anon;
revoke execute on function public.post_message(uuid, text) from public, anon;
revoke execute on function public.get_my_groups()      from public, anon;
revoke execute on function public.delete_account()     from public, anon;
revoke execute on function public._leave(uuid, uuid)   from public, anon, authenticated;
revoke execute on function public.handle_new_user()    from public, anon, authenticated;
grant execute on function public.save_profile(text, jsonb, timestamptz, numeric, numeric, numeric, text) to authenticated;
grant execute on function public.create_group(text)   to authenticated;
grant execute on function public.join_group(text)     to authenticated;
grant execute on function public.leave_group(uuid)    to authenticated;
grant execute on function public.post_message(uuid, text) to authenticated;
grant execute on function public.get_my_groups()      to authenticated;
grant execute on function public.delete_account()     to authenticated;

-- ========== Accès à la table profiles (lecture de son propre profil, limitée par la policy RLS) ==========
-- Nécessaire si « Grant API access to new tables automatically » est décoché à la création du projet.
grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
