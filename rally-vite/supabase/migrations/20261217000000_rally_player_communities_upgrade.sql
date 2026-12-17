begin;

alter table public.profiles
  add column if not exists sports text[] not null default '{}',
  add column if not exists skill_level text,
  add column if not exists preferred_location text,
  add column if not exists preferred_days text[] not null default '{}',
  add column if not exists availability text[] not null default '{}',
  add column if not exists preferred_game_type text,
  add column if not exists introduction text,
  add column if not exists profile_visibility text not null default 'public';

alter table public.rally_communities
  add column if not exists visibility text not null default 'public',
  add column if not exists updated_at timestamptz not null default now();

alter table public.rally_community_members
  add column if not exists role text not null default 'member',
  add column if not exists status text not null default 'accepted',
  add column if not exists requested_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.rally_communities'::regclass
      and conname = 'rally_communities_visibility_check'
  ) then
    alter table public.rally_communities
      add constraint rally_communities_visibility_check
      check (visibility in ('public', 'private'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.rally_community_members'::regclass
      and conname = 'rally_community_members_role_check'
  ) then
    alter table public.rally_community_members
      add constraint rally_community_members_role_check
      check (role in ('owner', 'moderator', 'member'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.rally_community_members'::regclass
      and conname = 'rally_community_members_status_check'
  ) then
    alter table public.rally_community_members
      add constraint rally_community_members_status_check
      check (status in ('pending', 'accepted'));
  end if;
end
$$;

create table if not exists public.rally_community_announcements (
  announcement_id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.rally_communities(community_id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 80),
  body text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);

create table if not exists public.rally_community_games (
  community_id uuid not null references public.rally_communities(community_id) on delete cascade,
  game_id uuid not null references public.games(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (community_id, game_id)
);

create or replace function public.request_rally_community_membership(p_community_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  community_visibility text;
  existing_status text;
begin
  if auth.uid() is null then raise exception 'Sign in to join communities.'; end if;
  select visibility into community_visibility
  from public.rally_communities
  where community_id = p_community_id;
  if not found then raise exception 'Community not found.'; end if;

  select status into existing_status
  from public.rally_community_members
  where community_id = p_community_id and user_id = auth.uid();
  if found then
    return existing_status;
  end if;

  insert into public.rally_community_members
    (community_id, user_id, role, status)
  values
    (p_community_id, auth.uid(), 'member',
     case when community_visibility = 'private' then 'pending' else 'accepted' end);

  return case when community_visibility = 'private' then 'pending' else 'accepted' end;
end;
$$;

revoke all on function public.request_rally_community_membership(uuid) from public, anon;
grant execute on function public.request_rally_community_membership(uuid) to authenticated;

create or replace function public.respond_rally_community_membership(
  p_community_id uuid,
  p_user_id uuid,
  p_accept boolean
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_role text;
begin
  if auth.uid() is null then raise exception 'Sign in to manage communities.'; end if;
  select role into actor_role
  from public.rally_community_members
  where community_id = p_community_id
    and user_id = auth.uid()
    and status = 'accepted';
  if actor_role not in ('owner', 'moderator') then
    raise exception 'Only community owners and moderators can manage membership.';
  end if;
  if p_accept then
    update public.rally_community_members
    set status = 'accepted'
    where community_id = p_community_id
      and user_id = p_user_id
      and status = 'pending';
  else
    delete from public.rally_community_members
    where community_id = p_community_id
      and user_id = p_user_id
      and status = 'pending';
  end if;
  return p_accept;
end;
$$;

revoke all on function public.respond_rally_community_membership(uuid, uuid, boolean) from public, anon;
grant execute on function public.respond_rally_community_membership(uuid, uuid, boolean) to authenticated;

alter table public.rally_community_announcements enable row level security;
alter table public.rally_community_games enable row level security;

drop policy if exists "RALLY community members read announcements" on public.rally_community_announcements;
create policy "RALLY community members read announcements"
  on public.rally_community_announcements for select to authenticated
  using (exists (
    select 1 from public.rally_community_members member
    where member.community_id = rally_community_announcements.community_id
      and member.user_id = auth.uid()
      and member.status = 'accepted'
  ));

drop policy if exists "RALLY community managers publish announcements" on public.rally_community_announcements;
create policy "RALLY community managers publish announcements"
  on public.rally_community_announcements for insert to authenticated
  with check (
    author_id = auth.uid()
    and exists (
      select 1 from public.rally_community_members member
      where member.community_id = rally_community_announcements.community_id
        and member.user_id = auth.uid()
        and member.status = 'accepted'
        and member.role in ('owner', 'moderator')
    )
  );

drop policy if exists "RALLY accepted members read community games" on public.rally_community_games;
create policy "RALLY accepted members read community games"
  on public.rally_community_games for select to authenticated
  using (exists (
    select 1 from public.rally_community_members member
    where member.community_id = rally_community_games.community_id
      and member.user_id = auth.uid()
      and member.status = 'accepted'
  ));

drop policy if exists "RALLY community managers link games" on public.rally_community_games;
create policy "RALLY community managers link games"
  on public.rally_community_games for insert to authenticated
  with check (
    created_by = auth.uid()
    and exists (
      select 1 from public.rally_community_members member
      where member.community_id = rally_community_games.community_id
        and member.user_id = auth.uid()
        and member.status = 'accepted'
        and member.role in ('owner', 'moderator')
    )
  );

notify pgrst, 'reload schema';

commit;
