begin;

create table if not exists public.rally_communities (
  community_id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 3 and 60),
  sport text not null,
  skill_level text not null,
  regular_meet text not null default 'To be arranged',
  meeting_time time,
  public_area text not null check (char_length(btrim(public_area)) between 3 and 100),
  description text not null check (char_length(btrim(description)) between 1 and 240),
  created_at timestamptz not null default now()
);

create table if not exists public.rally_community_members (
  community_id uuid not null references public.rally_communities(community_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (community_id, user_id)
);

alter table public.rally_communities enable row level security;
alter table public.rally_community_members enable row level security;

revoke all on public.rally_communities from public, anon, authenticated;
revoke all on public.rally_community_members from public, anon, authenticated;
grant select, insert on public.rally_communities to authenticated;
grant select, insert, delete on public.rally_community_members to authenticated;

drop policy if exists "RALLY communities are public to authenticated players" on public.rally_communities;
create policy "RALLY communities are public to authenticated players"
  on public.rally_communities for select to authenticated using (true);

drop policy if exists "RALLY players create communities" on public.rally_communities;
create policy "RALLY players create communities"
  on public.rally_communities for insert to authenticated
  with check (auth.uid() = creator_id);

drop policy if exists "RALLY community members are visible" on public.rally_community_members;
create policy "RALLY community members are visible"
  on public.rally_community_members for select to authenticated using (true);

drop policy if exists "RALLY players join communities" on public.rally_community_members;
create policy "RALLY players join communities"
  on public.rally_community_members for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "RALLY players leave communities" on public.rally_community_members;
create policy "RALLY players leave communities"
  on public.rally_community_members for delete to authenticated
  using (auth.uid() = user_id);

commit;
