begin;

create table if not exists public.rally_notifications (
  notification_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  title text not null,
  message text not null,
  game_id text,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id, dedupe_key)
);

create index if not exists rally_notifications_inbox_idx
  on public.rally_notifications (user_id, created_at desc);

alter table public.rally_notifications enable row level security;
revoke all on table public.rally_notifications from public, anon, authenticated;
grant select on table public.rally_notifications to authenticated;

create policy "Players can read their own RALLY notifications"
  on public.rally_notifications
  for select
  to authenticated
  using (auth.uid() = user_id);

create or replace function public.enqueue_rally_notification(
  p_user_id uuid,
  p_event_type text,
  p_title text,
  p_message text,
  p_game_id text,
  p_dedupe_key text
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.rally_notifications (
    user_id, event_type, title, message, game_id, dedupe_key
  )
  values (
    p_user_id, p_event_type, p_title, p_message, p_game_id, p_dedupe_key
  )
  on conflict (user_id, dedupe_key) do nothing;
$$;

revoke all on function public.enqueue_rally_notification(uuid, text, text, text, text, text)
  from public, anon, authenticated;

create or replace function public.mark_rally_notification_read(p_notification_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to update notifications.';
  end if;

  update public.rally_notifications
  set read_at = coalesce(read_at, now())
  where notification_id = p_notification_id
    and user_id = auth.uid();
  return found;
end;
$$;

create or replace function public.mark_all_rally_notifications_read()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  updated_count integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in to update notifications.';
  end if;

  update public.rally_notifications
  set read_at = now()
  where user_id = auth.uid()
    and read_at is null;
  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;

revoke all on function public.mark_rally_notification_read(uuid) from public, anon;
revoke all on function public.mark_all_rally_notifications_read() from public, anon;
grant execute on function public.mark_rally_notification_read(uuid) to authenticated;
grant execute on function public.mark_all_rally_notifications_read() to authenticated;

create or replace function public.notify_rally_join_request_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  game_name text;
  game_host uuid;
begin
  select game.name, game.host_id
    into game_name, game_host
  from public.games game
  where game.id::text = new.game_id;

  if tg_op = 'INSERT' and new.status = 'pending' then
    perform public.enqueue_rally_notification(
      game_host, 'join_request', 'New join request',
      'A player has requested to join ' || coalesce(game_name, 'your game') || '.',
      new.game_id, 'join-request:' || new.request_id::text
    );
  elsif tg_op = 'UPDATE' and old.status = 'pending'
    and new.status in ('accepted', 'declined')
  then
    perform public.enqueue_rally_notification(
      new.player_id,
      case when new.status = 'accepted' then 'join_approved' else 'join_declined' end,
      case when new.status = 'accepted' then 'Join request approved' else 'Join request declined' end,
      case when new.status = 'accepted'
        then 'The host approved your request to join ' || coalesce(game_name, 'the game') || '.'
        else 'The host declined your request to join ' || coalesce(game_name, 'the game') || '.'
      end,
      new.game_id,
      'join-response:' || new.request_id::text || ':' || new.status
    );
  elsif tg_op = 'UPDATE' and old.status <> 'pending' and new.status = 'pending' then
    perform public.enqueue_rally_notification(
      game_host, 'join_request', 'New join request',
      'A player has requested to join ' || coalesce(game_name, 'your game') || '.',
      new.game_id, 'join-request:' || new.request_id::text || ':' || clock_timestamp()::text
    );
  end if;
  return new;
end;
$$;

drop trigger if exists rally_notify_join_request_change on public.rally_game_join_requests;
create trigger rally_notify_join_request_change
  after insert or update of status on public.rally_game_join_requests
  for each row execute function public.notify_rally_join_request_change();

create or replace function public.notify_rally_game_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  game_id_text text;
  game_name text;
  host_id uuid;
  recipient_id uuid;
  notification_type text;
  notification_title text;
  notification_message text;
  change_key text;
  cancelled boolean := false;
begin
  if tg_op = 'DELETE' then
    game_id_text := old.id::text;
    game_name := old.name;
    host_id := old.host_id;
    cancelled := true;
  else
    game_id_text := new.id::text;
    game_name := new.name;
    host_id := new.host_id;
    cancelled := old.status::text = 'published'
      and new.status::text not in ('published', 'completed');
  end if;

  if tg_op = 'DELETE' or cancelled then
    notification_type := 'game_cancelled';
    notification_title := 'Game cancelled';
    notification_message := coalesce(game_name, 'A game') || ' is no longer available.';
    change_key := 'game-cancelled:' || game_id_text;
  elsif old.starts_at is distinct from new.starts_at then
    notification_type := 'game_rescheduled';
    notification_title := 'Game rescheduled';
    notification_message := coalesce(game_name, 'A game') || ' has a new start time. Check the game details.';
    change_key := 'game-rescheduled:' || game_id_text || ':' || new.starts_at::text;
  elsif to_jsonb(old) -> 'name' is distinct from to_jsonb(new) -> 'name'
    or to_jsonb(old) -> 'description' is distinct from to_jsonb(new) -> 'description'
    or to_jsonb(old) -> 'sport' is distinct from to_jsonb(new) -> 'sport'
    or to_jsonb(old) -> 'venue' is distinct from to_jsonb(new) -> 'venue'
    or to_jsonb(old) -> 'skill' is distinct from to_jsonb(new) -> 'skill'
    or to_jsonb(old) -> 'venue_type' is distinct from to_jsonb(new) -> 'venue_type'
    or to_jsonb(old) -> 'min_age' is distinct from to_jsonb(new) -> 'min_age'
    or to_jsonb(old) -> 'max_age' is distinct from to_jsonb(new) -> 'max_age'
    or to_jsonb(old) -> 'gender_eligibility' is distinct from to_jsonb(new) -> 'gender_eligibility'
    or to_jsonb(old) -> 'total_spots' is distinct from to_jsonb(new) -> 'total_spots'
    or to_jsonb(old) -> 'join_mode' is distinct from to_jsonb(new) -> 'join_mode'
  then
    notification_type := 'game_updated';
    notification_title := 'Game details updated';
    notification_message := coalesce(game_name, 'A game') || ' has important updates. Check the game details.';
    change_key := 'game-updated:' || game_id_text || ':' || clock_timestamp()::text;
  else
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  for recipient_id in
    select request.player_id
    from public.rally_game_join_requests request
    where request.game_id = game_id_text
      and request.status in ('pending', 'accepted')
    union
    select coalesce(
      to_jsonb(participant) ->> 'user_id',
      to_jsonb(participant) ->> 'player_id',
      to_jsonb(participant) ->> 'profile_id'
    )::uuid
    from public.game_participants participant
    where coalesce(
      to_jsonb(participant) ->> 'game_id',
      to_jsonb(participant) ->> 'rally_game_id'
    ) = game_id_text
      and coalesce(
        to_jsonb(participant) ->> 'user_id',
        to_jsonb(participant) ->> 'player_id',
        to_jsonb(participant) ->> 'profile_id'
      ) is not null
    union
    select entry.player_id
    from public.rally_game_waitlist entry
    where entry.game_id = game_id_text
      and entry.status in ('waiting', 'offered', 'approval_pending')
    union
    select host_id
  loop
    if recipient_id is not null and recipient_id <> host_id then
      perform public.enqueue_rally_notification(
        recipient_id, notification_type, notification_title,
        notification_message, game_id_text, change_key
      );
    end if;
  end loop;

  if tg_op = 'UPDATE' and new.status::text <> 'published' then
    update public.rally_game_waitlist
    set status = 'expired',
        offered_until = null
    where game_id = game_id_text
      and status in ('waiting', 'offered', 'approval_pending');
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists rally_notify_game_update on public.games;
create trigger rally_notify_game_update
  after update on public.games
  for each row execute function public.notify_rally_game_change();

drop trigger if exists rally_notify_game_delete on public.games;
create trigger rally_notify_game_delete
  before delete on public.games
  for each row execute function public.notify_rally_game_change();

create or replace function public.notify_rally_upcoming_games()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  upcoming record;
  recipient_id uuid;
  notified_count integer := 0;
begin
  for upcoming in
    select game.id::text as game_id, game.name, game.host_id, game.starts_at
    from public.games game
    where game.status::text = 'published'
      and game.starts_at > now() + interval '23 hours 30 minutes'
      and game.starts_at <= now() + interval '24 hours'
  loop
    for recipient_id in
      select upcoming.host_id
      union
      select coalesce(
        to_jsonb(participant) ->> 'user_id',
        to_jsonb(participant) ->> 'player_id',
        to_jsonb(participant) ->> 'profile_id'
      )::uuid
      from public.game_participants participant
      where coalesce(
        to_jsonb(participant) ->> 'game_id',
        to_jsonb(participant) ->> 'rally_game_id'
      ) = upcoming.game_id
        and coalesce(
          to_jsonb(participant) ->> 'user_id',
          to_jsonb(participant) ->> 'player_id',
          to_jsonb(participant) ->> 'profile_id'
        ) is not null
    loop
      perform public.enqueue_rally_notification(
        recipient_id, 'game_approaching', 'Game coming up',
        coalesce(upcoming.name, 'Your game') || ' starts in about 24 hours.',
        upcoming.game_id,
        'game-approaching:' || upcoming.game_id || ':' || upcoming.starts_at::text
      );
      notified_count := notified_count + 1;
    end loop;
  end loop;
  return notified_count;
end;
$$;

revoke all on function public.notify_rally_upcoming_games() from public, anon, authenticated;

create table if not exists public.rally_player_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

alter table public.rally_player_blocks enable row level security;
revoke all on table public.rally_player_blocks from public, anon, authenticated;

create or replace function public.is_rally_blocked_pair(p_first uuid, p_second uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_first is not null and p_second is not null and exists (
    select 1
    from public.rally_player_blocks block
    where (block.blocker_id = p_first and block.blocked_id = p_second)
       or (block.blocker_id = p_second and block.blocked_id = p_first)
  );
$$;

revoke all on function public.is_rally_blocked_pair(uuid, uuid) from public, anon, authenticated;

create or replace function public.is_rally_blocked_user(p_player_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and p_player_id is not null and exists (
    select 1
    from public.rally_player_blocks block
    where (block.blocker_id = auth.uid() and block.blocked_id = p_player_id)
       or (block.blocker_id = p_player_id and block.blocked_id = auth.uid())
  );
$$;

revoke all on function public.is_rally_blocked_user(uuid) from public, anon;
grant execute on function public.is_rally_blocked_user(uuid) to authenticated;

drop policy if exists "RALLY hides games from blocked players" on public.games;
create policy "RALLY hides games from blocked players"
  on public.games
  as restrictive
  for select
  to authenticated
  using (
    public.is_rally_admin()
    or not public.is_rally_blocked_user(host_id)
  );

create or replace function public.block_rally_player(p_player_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to block a player.';
  end if;
  if p_player_id is null or p_player_id = auth.uid() then
    raise exception 'You cannot block yourself.';
  end if;
  if not exists (select 1 from public.profiles profile where profile.id = p_player_id) then
    raise exception 'This RALLY player could not be found.';
  end if;
  insert into public.rally_player_blocks (blocker_id, blocked_id)
  values (auth.uid(), p_player_id)
  on conflict (blocker_id, blocked_id) do nothing;
  delete from public.rally_friendships friendship
  where (friendship.user_low = auth.uid() and friendship.user_high = p_player_id)
     or (friendship.user_low = p_player_id and friendship.user_high = auth.uid());
  delete from public.rally_game_invitations invitation
  where (invitation.host_id = auth.uid() and invitation.invitee_id = p_player_id)
     or (invitation.host_id = p_player_id and invitation.invitee_id = auth.uid());
  delete from public.rally_game_join_requests request
  where request.game_id in (
    select game.id::text
    from public.games game
    where game.host_id = auth.uid() or game.host_id = p_player_id
  )
    and (request.player_id = auth.uid() or request.player_id = p_player_id)
    and request.status = 'pending';
end;
$$;

create or replace function public.unblock_rally_player(p_player_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage blocked players.';
  end if;
  delete from public.rally_player_blocks
  where blocker_id = auth.uid()
    and blocked_id = p_player_id;
  return found;
end;
$$;

create or replace function public.get_my_rally_blocked_players()
returns table (player_id uuid, display_name text, blocked_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select block.blocked_id,
         coalesce(profile.display_name, 'RALLY player')::text,
         block.created_at
  from public.rally_player_blocks block
  left join public.profiles profile on profile.id = block.blocked_id
  where block.blocker_id = auth.uid()
  order by block.created_at desc;
$$;

revoke all on function public.block_rally_player(uuid) from public, anon;
revoke all on function public.unblock_rally_player(uuid) from public, anon;
revoke all on function public.get_my_rally_blocked_players() from public, anon;
grant execute on function public.block_rally_player(uuid) to authenticated;
grant execute on function public.unblock_rally_player(uuid) to authenticated;
grant execute on function public.get_my_rally_blocked_players() to authenticated;

create or replace function public.prevent_blocked_rally_contact()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  row_data jsonb := to_jsonb(new);
  first_user uuid;
  second_user uuid;
  message_game_id text;
  game_host_id uuid;
begin
  if tg_table_name = 'rally_friendships' then
    first_user := (row_data ->> 'user_low')::uuid;
    second_user := (row_data ->> 'user_high')::uuid;
    if public.is_rally_blocked_pair(first_user, second_user) then
      raise exception 'This interaction is unavailable because one player has blocked the other.';
    end if;
  elsif tg_table_name = 'rally_game_invitations' then
    first_user := (row_data ->> 'host_id')::uuid;
    second_user := (row_data ->> 'invitee_id')::uuid;
    if public.is_rally_blocked_pair(first_user, second_user) then
      raise exception 'This player cannot be invited.';
    end if;
  elsif tg_table_name = 'rally_game_join_requests' then
    first_user := (row_data ->> 'player_id')::uuid;
    select game.host_id into game_host_id
    from public.games game
    where game.id::text = row_data ->> 'game_id';
    if public.is_rally_blocked_pair(first_user, game_host_id) then
      raise exception 'This player cannot request to join this game.';
    end if;
  elsif tg_table_name = 'rally_game_messages' then
    first_user := (row_data ->> 'sender_id')::uuid;
    message_game_id := row_data ->> 'game_id';
    if exists (
      select 1
      from public.games game
      where game.id::text = message_game_id
        and public.is_rally_blocked_pair(first_user, game.host_id)
    ) or exists (
      select 1
      from public.game_participants participant
      where coalesce(
        to_jsonb(participant) ->> 'game_id',
        to_jsonb(participant) ->> 'rally_game_id'
      ) = message_game_id
        and public.is_rally_blocked_pair(
          first_user,
          coalesce(
            to_jsonb(participant) ->> 'user_id',
            to_jsonb(participant) ->> 'player_id',
            to_jsonb(participant) ->> 'profile_id'
          )::uuid
        )
    ) then
      raise exception 'This message cannot be sent because a player has blocked another player in this game.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_blocked_rally_contact() from public, anon, authenticated;

drop trigger if exists rally_prevent_blocked_friendship on public.rally_friendships;
create trigger rally_prevent_blocked_friendship
  before insert or update on public.rally_friendships
  for each row execute function public.prevent_blocked_rally_contact();

drop trigger if exists rally_prevent_blocked_invite on public.rally_game_invitations;
create trigger rally_prevent_blocked_invite
  before insert or update on public.rally_game_invitations
  for each row execute function public.prevent_blocked_rally_contact();

drop trigger if exists rally_prevent_blocked_join_request on public.rally_game_join_requests;
create trigger rally_prevent_blocked_join_request
  before insert or update on public.rally_game_join_requests
  for each row execute function public.prevent_blocked_rally_contact();

drop trigger if exists rally_prevent_blocked_chat on public.rally_game_messages;
create trigger rally_prevent_blocked_chat
  before insert on public.rally_game_messages
  for each row execute function public.prevent_blocked_rally_contact();

create or replace function public.get_rally_game_messages(p_game_id text)
returns table (
  message_id uuid,
  sender_id uuid,
  sender_name text,
  message text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  game_host_id uuid;
begin
  if actor_id is null then
    raise exception 'Sign in to view game chat.';
  end if;
  select game.host_id into game_host_id
  from public.games game
  where game.id::text = p_game_id;
  if not found then
    raise exception 'This game no longer exists.';
  end if;
  if actor_id <> game_host_id
    and not public.is_rally_game_participant(p_game_id, actor_id)
  then
    raise exception 'Only the host and joined players can view this chat.';
  end if;

  return query
  select chat.message_id, chat.sender_id,
    coalesce(profile.display_name, 'RALLY player')::text,
    chat.message, chat.created_at
  from public.rally_game_messages chat
  left join public.profiles profile on profile.id = chat.sender_id
  where chat.game_id = p_game_id
    and not public.is_rally_blocked_pair(actor_id, chat.sender_id)
  order by chat.created_at;
end;
$$;

revoke all on function public.get_rally_game_messages(text) from public, anon;
grant execute on function public.get_rally_game_messages(text) to authenticated;

create table if not exists public.rally_safety_reports (
  report_id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users(id) on delete cascade,
  target_type text not null check (target_type in ('player', 'game')),
  target_user_id uuid references auth.users(id) on delete set null,
  game_id text,
  reason text not null check (reason in (
    'harassment',
    'inappropriate_behaviour',
    'fake_or_misleading_game',
    'unsafe_activity',
    'spam',
    'other'
  )),
  explanation text check (explanation is null or char_length(explanation) <= 1000),
  created_at timestamptz not null default now(),
  check (
    (target_type = 'player' and target_user_id is not null and target_user_id <> reporter_id)
    or (target_type = 'game' and game_id is not null and target_user_id is null)
  )
);

create index if not exists rally_safety_reports_created_idx
  on public.rally_safety_reports (created_at desc);

alter table public.rally_safety_reports enable row level security;
revoke all on table public.rally_safety_reports from public, anon, authenticated;
grant select on table public.rally_safety_reports to authenticated;

create policy "Only RALLY administrators can read safety reports"
  on public.rally_safety_reports
  for select
  to authenticated
  using (public.is_rally_admin());

create or replace function public.submit_rally_safety_report(
  p_target_type text,
  p_target_user_id uuid,
  p_game_id text,
  p_reason text,
  p_explanation text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  game_host_id uuid;
  new_report_id uuid;
begin
  if actor_id is null then
    raise exception 'Sign in to send a safety report.';
  end if;
  if p_reason not in (
    'harassment', 'inappropriate_behaviour', 'fake_or_misleading_game',
    'unsafe_activity', 'spam', 'other'
  ) then
    raise exception 'Choose a report category.';
  end if;
  if p_explanation is not null and char_length(p_explanation) > 1000 then
    raise exception 'The explanation must be 1,000 characters or fewer.';
  end if;

  if p_target_type = 'game' then
    if p_game_id is null or p_target_user_id is not null then
      raise exception 'Choose a game to report.';
    end if;
    select game.host_id into game_host_id
    from public.games game
    where game.id::text = p_game_id
      and (
        game.host_id = actor_id
        or game.visibility = 'public'
        or (game.visibility = 'friends' and exists (
          select 1 from public.rally_friendships friendship
          where friendship.status = 'accepted'
            and ((friendship.user_low = game.host_id and friendship.user_high = actor_id)
              or (friendship.user_high = game.host_id and friendship.user_low = actor_id))
        ))
        or (game.visibility = 'invitees' and public.can_access_invite_only_rally_game(p_game_id))
      );
    if not found then
      raise exception 'This game is not available to report.';
    end if;
  elsif p_target_type = 'player' then
    if p_target_user_id is null or p_target_user_id = actor_id or p_game_id is null then
      raise exception 'Choose another player in this game to report.';
    end if;
    select game.host_id into game_host_id
    from public.games game
    where game.id::text = p_game_id;
    if not found
      or (p_target_user_id <> game_host_id
        and not public.is_rally_game_participant(p_game_id, p_target_user_id))
    then
      raise exception 'The selected player is not part of this game.';
    end if;
    if actor_id <> game_host_id
      and not public.is_rally_game_participant(p_game_id, actor_id)
      and not exists (
        select 1 from public.games game
        where game.id::text = p_game_id
          and game.status::text = 'published'
          and (
            game.visibility = 'public'
            or (game.visibility = 'friends' and exists (
              select 1 from public.rally_friendships friendship
              where friendship.status = 'accepted'
                and ((friendship.user_low = game.host_id and friendship.user_high = actor_id)
                  or (friendship.user_high = game.host_id and friendship.user_low = actor_id))
            ))
            or (game.visibility = 'invitees'
              and public.can_access_invite_only_rally_game(p_game_id))
          )
      )
    then
      raise exception 'You cannot report a player in a game you cannot access.';
    end if;
  else
    raise exception 'Choose whether you are reporting a player or a game.';
  end if;

  insert into public.rally_safety_reports (
    reporter_id, target_type, target_user_id, game_id, reason, explanation
  )
  values (
    actor_id, p_target_type, p_target_user_id, p_game_id, p_reason,
    nullif(btrim(p_explanation), '')
  )
  returning report_id into new_report_id;
  return new_report_id;
end;
$$;

revoke all on function public.submit_rally_safety_report(text, uuid, text, text, text)
  from public, anon;
grant execute on function public.submit_rally_safety_report(text, uuid, text, text, text)
  to authenticated;

create table if not exists public.rally_waitlist_settings (
  singleton boolean primary key default true check (singleton),
  offer_minutes smallint not null default 15 check (offer_minutes between 5 and 120)
);

insert into public.rally_waitlist_settings (singleton, offer_minutes)
values (true, 15)
on conflict (singleton) do nothing;

alter table public.rally_waitlist_settings enable row level security;
revoke all on table public.rally_waitlist_settings from public, anon, authenticated;

create or replace function public.set_rally_waitlist_offer_minutes(p_minutes smallint)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_rally_admin() then
    raise exception 'Only a RALLY administrator can change the waitlist offer period.';
  end if;
  if p_minutes not between 5 and 120 then
    raise exception 'The waitlist offer period must be between 5 and 120 minutes.';
  end if;
  update public.rally_waitlist_settings
  set offer_minutes = p_minutes
  where singleton;
end;
$$;

revoke all on function public.set_rally_waitlist_offer_minutes(smallint) from public, anon;
grant execute on function public.set_rally_waitlist_offer_minutes(smallint) to authenticated;

create table if not exists public.rally_game_waitlist (
  entry_id uuid primary key default gen_random_uuid(),
  game_id text not null,
  player_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'waiting'
    check (status in ('waiting', 'offered', 'approval_pending', 'accepted', 'declined', 'expired', 'withdrawn')),
  requested_at timestamptz not null default now(),
  offered_at timestamptz,
  offered_until timestamptz,
  accepted_at timestamptz,
  approval_requested_at timestamptz,
  unique (entry_id, game_id, player_id)
);

create unique index if not exists rally_waitlist_one_active_player_idx
  on public.rally_game_waitlist (game_id, player_id)
  where status in ('waiting', 'offered', 'approval_pending');

create unique index if not exists rally_waitlist_one_offer_per_game_idx
  on public.rally_game_waitlist (game_id)
  where status = 'offered';

create index if not exists rally_waitlist_queue_idx
  on public.rally_game_waitlist (game_id, requested_at, entry_id)
  where status = 'waiting';

create or replace function public.prevent_rally_capacity_below_occupancy()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  occupied_count integer;
begin
  if new.total_spots >= old.total_spots then return new; end if;

  select count(distinct attendee_id)::integer into occupied_count
  from (
    select coalesce(
      to_jsonb(participant) ->> 'user_id',
      to_jsonb(participant) ->> 'player_id',
      to_jsonb(participant) ->> 'profile_id'
    )::uuid as attendee_id
    from public.game_participants participant
    where coalesce(
      to_jsonb(participant) ->> 'game_id',
      to_jsonb(participant) ->> 'rally_game_id'
    ) = old.id::text
    union
    select entry.player_id
    from public.rally_game_waitlist entry
    where entry.game_id = old.id::text
      and (entry.status = 'approval_pending'
        or (entry.status = 'offered' and entry.offered_until > now()))
  ) attendees;

  if coalesce(new.total_spots, 0) < coalesce(occupied_count, 0) then
    raise exception 'Game capacity cannot be reduced below its current players and reserved waitlist offers.';
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_rally_capacity_below_occupancy()
  from public, anon, authenticated;

drop trigger if exists rally_prevent_capacity_below_occupancy on public.games;
create trigger rally_prevent_capacity_below_occupancy
  before update of total_spots on public.games
  for each row execute function public.prevent_rally_capacity_below_occupancy();

alter table public.rally_game_waitlist enable row level security;
revoke all on table public.rally_game_waitlist from public, anon, authenticated;

alter table public.rally_game_join_requests
  add column if not exists waitlist_entry_id uuid;

create or replace function public.is_rally_waitlist_eligible(
  p_game_id text,
  p_player_id uuid,
  p_allow_participant boolean default false
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $$
declare
  game_row public.games%rowtype;
  player_gender text;
  player_birth_date date;
  player_age integer;
  player_is_admin boolean;
begin
  if p_player_id is null then return false; end if;
  select * into game_row
  from public.games game
  where game.id::text = p_game_id
    and game.status::text = 'published'
    and game.starts_at > now();
  if not found or p_player_id = game_row.host_id
    or (not p_allow_participant
      and public.is_rally_game_participant(p_game_id, p_player_id))
    or public.is_rally_blocked_pair(p_player_id, game_row.host_id)
    or exists (
      select 1
      from public.game_participants participant
      where coalesce(
        to_jsonb(participant) ->> 'game_id',
        to_jsonb(participant) ->> 'rally_game_id'
      ) = p_game_id
        and public.is_rally_blocked_pair(
          p_player_id,
          coalesce(
            to_jsonb(participant) ->> 'user_id',
            to_jsonb(participant) ->> 'player_id',
            to_jsonb(participant) ->> 'profile_id'
          )::uuid
        )
    )
  then
    return false;
  end if;

  if game_row.visibility = 'friends' and not exists (
    select 1 from public.rally_friendships friendship
    where friendship.status = 'accepted'
      and ((friendship.user_low = game_row.host_id and friendship.user_high = p_player_id)
        or (friendship.user_high = game_row.host_id and friendship.user_low = p_player_id))
  ) then
    return false;
  end if;
  if game_row.visibility = 'invitees' and not exists (
    select 1 from public.rally_game_invitations invitation
    where invitation.game_id = p_game_id
      and invitation.invitee_id = p_player_id
      and invitation.status in ('pending', 'accepted')
  ) then
    return false;
  end if;

  select profile.gender, profile.is_admin
    into player_gender, player_is_admin
  from public.profiles profile
  where profile.id = p_player_id;
  if coalesce(player_is_admin, false) then return true; end if;
  select birth.birth_date into player_birth_date
  from private.rally_player_birth_dates birth
  where birth.user_id = p_player_id;
  if player_gender is null or player_birth_date is null
    or game_row.min_age is null or game_row.max_age is null
  then
    return false;
  end if;

  player_age := private.rally_age_on_date(player_birth_date, current_date);
  return player_age between game_row.min_age and game_row.max_age
    and (game_row.gender_eligibility = 'all'
      or game_row.gender_eligibility = player_gender);
end;
$$;

revoke all on function public.is_rally_waitlist_eligible(text, uuid, boolean)
  from public, anon, authenticated;

create or replace function public.rally_issue_next_waitlist_offer(p_game_id text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  game_capacity integer;
  occupied_count integer;
  offer_exists boolean;
  next_entry public.rally_game_waitlist%rowtype;
  offer_minutes smallint;
begin
  select game.total_spots into game_capacity
  from public.games game
  where game.id::text = p_game_id
    and game.status::text = 'published'
    and game.starts_at > now()
  for update;
  if not found then return null; end if;

  update public.rally_game_waitlist
  set status = 'expired'
  where game_id = p_game_id
    and status = 'offered'
    and offered_until <= now();

  select exists (
    select 1 from public.rally_game_waitlist entry
    where entry.game_id = p_game_id
      and (entry.status = 'approval_pending'
        or (entry.status = 'offered' and entry.offered_until > now()))
  ) into offer_exists;
  if offer_exists then return null; end if;

  select count(distinct coalesce(
    to_jsonb(participant) ->> 'user_id',
    to_jsonb(participant) ->> 'player_id',
    to_jsonb(participant) ->> 'profile_id'
  ))::integer into occupied_count
  from public.game_participants participant
  where coalesce(
    to_jsonb(participant) ->> 'game_id',
    to_jsonb(participant) ->> 'rally_game_id'
  ) = p_game_id;
  if coalesce(occupied_count, 0) >= coalesce(game_capacity, 0) then
    return null;
  end if;

  select settings.offer_minutes into offer_minutes
  from public.rally_waitlist_settings settings
  where settings.singleton;

  loop
    select entry.* into next_entry
    from public.rally_game_waitlist entry
    where entry.game_id = p_game_id
      and entry.status = 'waiting'
    order by entry.requested_at, entry.entry_id
    limit 1
    for update;
    if not found then return null; end if;

    if public.is_rally_waitlist_eligible(p_game_id, next_entry.player_id) then
      update public.rally_game_waitlist
      set status = 'offered',
          offered_at = now(),
          offered_until = now() + make_interval(mins => coalesce(offer_minutes, 15))
      where entry_id = next_entry.entry_id;
      perform public.enqueue_rally_notification(
        next_entry.player_id, 'waitlist_offer', 'A spot is available',
        'A spot opened in this game. Accept the offer before it expires.',
        p_game_id, 'waitlist-offer:' || next_entry.entry_id::text
      );
      return next_entry.entry_id;
    end if;

    update public.rally_game_waitlist
    set status = 'expired'
    where entry_id = next_entry.entry_id;
  end loop;
end;
$$;

revoke all on function public.rally_issue_next_waitlist_offer(text)
  from public, anon, authenticated;

create or replace function public.offer_rally_waitlist_after_capacity_increase()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.total_spots > old.total_spots then
    perform public.rally_issue_next_waitlist_offer(new.id::text);
  end if;
  return new;
end;
$$;

revoke all on function public.offer_rally_waitlist_after_capacity_increase()
  from public, anon, authenticated;

drop trigger if exists rally_offer_waitlist_after_capacity_increase on public.games;
create trigger rally_offer_waitlist_after_capacity_increase
  after update of total_spots on public.games
  for each row execute function public.offer_rally_waitlist_after_capacity_increase();

create or replace function public.join_rally_game_waitlist(p_game_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  game_capacity integer;
  occupied_count integer;
  reserved_count integer;
  entry public.rally_game_waitlist%rowtype;
  queue_position integer;
begin
  if actor_id is null then
    raise exception 'Sign in to join a game waitlist.';
  end if;
  select game.total_spots into game_capacity
  from public.games game
  where game.id::text = p_game_id
    and game.status::text = 'published'
    and game.starts_at > now()
  for update;
  if not found then raise exception 'This game is no longer available.'; end if;
  if not public.is_rally_waitlist_eligible(p_game_id, actor_id) then
    raise exception 'You are not eligible to join this game waitlist.';
  end if;

  select count(distinct coalesce(
    to_jsonb(participant) ->> 'user_id',
    to_jsonb(participant) ->> 'player_id',
    to_jsonb(participant) ->> 'profile_id'
  ))::integer into occupied_count
  from public.game_participants participant
  where coalesce(
    to_jsonb(participant) ->> 'game_id',
    to_jsonb(participant) ->> 'rally_game_id'
  ) = p_game_id;

  select count(*)::integer into reserved_count
  from public.rally_game_waitlist reservation
  where reservation.game_id = p_game_id
    and (reservation.status = 'approval_pending'
      or (reservation.status = 'offered' and reservation.offered_until > now()))
    and not public.is_rally_game_participant(p_game_id, reservation.player_id);

  select * into entry
  from public.rally_game_waitlist current_entry
  where current_entry.game_id = p_game_id
    and current_entry.player_id = actor_id
    and current_entry.status in ('waiting', 'offered', 'approval_pending')
  for update;

  if not found then
    if coalesce(occupied_count, 0) + coalesce(reserved_count, 0) < coalesce(game_capacity, 0) then
      raise exception 'There is still an open spot. Join the game instead of waiting.';
    end if;
    insert into public.rally_game_waitlist (game_id, player_id)
    values (p_game_id, actor_id)
    returning * into entry;
  end if;

  select count(*)::integer + 1 into queue_position
  from public.rally_game_waitlist earlier
  where earlier.game_id = p_game_id
    and earlier.status in ('waiting', 'offered', 'approval_pending')
    and (earlier.requested_at, earlier.entry_id) < (entry.requested_at, entry.entry_id);

  return jsonb_build_object(
    'entry_id', entry.entry_id,
    'status', entry.status,
    'position', queue_position,
    'offered_until', entry.offered_until
  );
end;
$$;

create or replace function public.get_my_rally_game_waitlist()
returns table (
  game_id text,
  entry_id uuid,
  status text,
  position integer,
  offered_until timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select entry.game_id, entry.entry_id, entry.status,
         case when entry.status in ('waiting', 'offered', 'approval_pending')
           then (
             select count(*)::integer + 1
             from public.rally_game_waitlist earlier
             where earlier.game_id = entry.game_id
               and earlier.status in ('waiting', 'offered', 'approval_pending')
               and (earlier.requested_at, earlier.entry_id) < (entry.requested_at, entry.entry_id)
           )
           else null
         end,
         entry.offered_until
  from public.rally_game_waitlist entry
  where entry.player_id = auth.uid()
    and entry.status in ('waiting', 'offered', 'approval_pending');
$$;

create or replace function public.leave_rally_game_waitlist(p_entry_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'Sign in to update your waitlist.'; end if;
  update public.rally_game_waitlist
  set status = 'withdrawn'
  where entry_id = p_entry_id
    and player_id = auth.uid()
    and status = 'waiting';
  return found;
end;
$$;

create or replace function public.respond_rally_game_waitlist_offer(
  p_entry_id uuid,
  p_accept boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  game_key text;
  entry public.rally_game_waitlist%rowtype;
  game_join_mode text;
  game_arg_type text;
  join_result text;
begin
  if actor_id is null then raise exception 'Sign in to respond to a waitlist offer.'; end if;
  if p_accept is null then raise exception 'Choose whether to accept this offer.'; end if;

  select waitlist.game_id into game_key
  from public.rally_game_waitlist waitlist
  where waitlist.entry_id = p_entry_id
    and waitlist.player_id = actor_id;
  if not found then raise exception 'This waitlist offer is no longer available.'; end if;

  perform 1 from public.games game
  where game.id::text = game_key
  for update;

  select waitlist.* into entry
  from public.rally_game_waitlist waitlist
  where waitlist.entry_id = p_entry_id
    and waitlist.player_id = actor_id
  for update;
  if entry.status <> 'offered' then
    raise exception 'This waitlist offer has already been answered.';
  end if;
  if entry.offered_until <= now() then
    update public.rally_game_waitlist set status = 'expired' where entry_id = entry.entry_id;
    perform public.rally_issue_next_waitlist_offer(game_key);
    return jsonb_build_object('accepted', false, 'expired', true, 'game_id', game_key);
  end if;
  if not p_accept then
    update public.rally_game_waitlist set status = 'declined' where entry_id = entry.entry_id;
    perform public.rally_issue_next_waitlist_offer(game_key);
    return jsonb_build_object('accepted', false, 'game_id', game_key);
  end if;
  if not public.is_rally_waitlist_eligible(game_key, actor_id) then
    update public.rally_game_waitlist set status = 'expired' where entry_id = entry.entry_id;
    perform public.rally_issue_next_waitlist_offer(game_key);
    return jsonb_build_object(
      'accepted', false,
      'expired', true,
      'ineligible', true,
      'game_id', game_key
    );
  end if;

  select game.join_mode into game_join_mode
  from public.games game
  where game.id::text = game_key
    and game.status::text = 'published'
    and game.starts_at > now();
  if not found then raise exception 'This game is no longer available.'; end if;

  if game_join_mode = 'approval' then
    select public.request_rally_game_join(game_key) into join_result;
    if join_result <> 'pending' then
      raise exception 'The host approval request could not be created.';
    end if;
    update public.rally_game_waitlist
    set status = 'approval_pending',
        approval_requested_at = now(),
        offered_until = null
    where entry_id = entry.entry_id;
    update public.rally_game_join_requests
    set waitlist_entry_id = entry.entry_id
    where game_id = game_key
      and player_id = actor_id
      and status = 'pending';
    return jsonb_build_object(
      'accepted', true,
      'approval_pending', true,
      'game_id', game_key
    );
  end if;

  select argument_type::regtype::text into game_arg_type
  from (
    select procedure.proargtypes[0] as argument_type
    from pg_proc procedure
    join pg_namespace namespace on namespace.oid = procedure.pronamespace
    where namespace.nspname = 'public'
      and procedure.proname = 'join_game'
      and procedure.pronargs = 1
      and procedure.proargnames[1] = 'p_game_id'
    order by case procedure.proargtypes[0]
      when 'uuid'::regtype::oid then 0
      when 'text'::regtype::oid then 1
      else 2
    end
    limit 1
  ) signature;
  if game_arg_type is null then
    raise exception 'The existing join_game(p_game_id) RPC was not found. Cannot accept this offer safely.';
  end if;
  execute format('select public.join_game($1::%s)', game_arg_type)
    using game_key;
  if not public.is_rally_game_participant(game_key, actor_id) then
    raise exception 'The game join did not complete. This offer remains available.';
  end if;
  update public.rally_game_waitlist
  set status = 'accepted', accepted_at = now(), offered_until = null
  where entry_id = entry.entry_id;
  perform public.rally_issue_next_waitlist_offer(game_key);
  return jsonb_build_object('accepted', true, 'game_id', game_key);
end;
$$;

create or replace function public.handle_rally_waitlist_request_response()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  entry_game_id text;
begin
  if tg_op = 'DELETE' then
    if old.status = 'pending' and old.waitlist_entry_id is not null then
      update public.rally_game_waitlist
      set status = 'expired',
          offered_until = null
      where entry_id = old.waitlist_entry_id
        and status = 'approval_pending'
      returning game_id into entry_game_id;
      if entry_game_id is not null then
        perform public.rally_issue_next_waitlist_offer(entry_game_id);
      end if;
    end if;
    return old;
  end if;

  if old.status = 'pending'
    and new.status in ('accepted', 'declined')
    and new.waitlist_entry_id is not null
  then
    update public.rally_game_waitlist
    set status = new.status,
        accepted_at = case when new.status = 'accepted' then now() else null end,
        offered_until = null
    where entry_id = new.waitlist_entry_id
      and status = 'approval_pending'
    returning game_id into entry_game_id;
    if entry_game_id is not null then
      perform public.rally_issue_next_waitlist_offer(entry_game_id);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists rally_waitlist_request_response on public.rally_game_join_requests;
create trigger rally_waitlist_request_response
  after update of status or delete on public.rally_game_join_requests
  for each row execute function public.handle_rally_waitlist_request_response();

create or replace function public.protect_rally_waitlist_approval_eligibility()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.status = 'pending'
    and new.status = 'accepted'
    and new.waitlist_entry_id is not null
    and not public.is_rally_waitlist_eligible(new.game_id, new.player_id, true)
  then
    raise exception 'This player is no longer eligible for the game.';
  end if;
  return new;
end;
$$;

revoke all on function public.protect_rally_waitlist_approval_eligibility()
  from public, anon, authenticated;

drop trigger if exists rally_protect_waitlist_approval_eligibility on public.rally_game_join_requests;
create trigger rally_protect_waitlist_approval_eligibility
  before update of status on public.rally_game_join_requests
  for each row execute function public.protect_rally_waitlist_approval_eligibility();

create or replace function public.enforce_rally_game_capacity_with_waitlist()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  participant_data jsonb := to_jsonb(new);
  game_key text := coalesce(participant_data ->> 'game_id', participant_data ->> 'rally_game_id');
  member_key text := coalesce(
    participant_data ->> 'user_id',
    participant_data ->> 'player_id',
    participant_data ->> 'profile_id'
  );
  capacity integer;
  occupied_count integer;
  reserved_count integer;
  game_host_id uuid;
begin
  if game_key is null or member_key is null then
    raise exception 'Could not verify the game capacity.';
  end if;
  select game.total_spots, game.host_id into capacity, game_host_id
  from public.games game
  where game.id::text = game_key
  for update;
  if not found then raise exception 'This game no longer exists.'; end if;
  if public.is_rally_game_participant(game_key, member_key::uuid) then
    return new;
  end if;
  if public.is_rally_blocked_pair(game_host_id, member_key::uuid) then
    raise exception 'This player cannot join this game.';
  end if;
  if exists (
    select 1
    from public.game_participants participant
    where coalesce(
      to_jsonb(participant) ->> 'game_id',
      to_jsonb(participant) ->> 'rally_game_id'
    ) = game_key
      and public.is_rally_blocked_pair(
        member_key::uuid,
        coalesce(
          to_jsonb(participant) ->> 'user_id',
          to_jsonb(participant) ->> 'player_id',
          to_jsonb(participant) ->> 'profile_id'
        )::uuid
      )
  ) then
    raise exception 'This player cannot join this game.';
  end if;

  select count(distinct coalesce(
    to_jsonb(participant) ->> 'user_id',
    to_jsonb(participant) ->> 'player_id',
    to_jsonb(participant) ->> 'profile_id'
  ))::integer into occupied_count
  from public.game_participants participant
  where coalesce(
    to_jsonb(participant) ->> 'game_id',
    to_jsonb(participant) ->> 'rally_game_id'
  ) = game_key;

  select count(*)::integer into reserved_count
  from public.rally_game_waitlist entry
  where entry.game_id = game_key
    and entry.player_id <> member_key::uuid
    and (entry.status = 'approval_pending'
      or (entry.status = 'offered' and entry.offered_until > now()))
    and not public.is_rally_game_participant(game_key, entry.player_id);

  if coalesce(occupied_count, 0) + coalesce(reserved_count, 0) >= coalesce(capacity, 0) then
    raise exception 'There are no open spots left in this game.';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_rally_game_capacity_with_waitlist()
  from public, anon, authenticated;

drop trigger if exists rally_enforce_capacity_with_waitlist on public.game_participants;
create trigger rally_enforce_capacity_with_waitlist
  before insert on public.game_participants
  for each row execute function public.enforce_rally_game_capacity_with_waitlist();

create or replace function public.notify_rally_participant_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  participant_data jsonb;
  game_key text;
  member_key uuid;
  game_host uuid;
  game_name text;
  capacity integer;
  attendees integer;
  effective_occupancy integer;
  updated_waitlist_count integer := 0;
begin
  participant_data := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  game_key := coalesce(participant_data ->> 'game_id', participant_data ->> 'rally_game_id');
  member_key := coalesce(
    participant_data ->> 'user_id',
    participant_data ->> 'player_id',
    participant_data ->> 'profile_id'
  )::uuid;

  select game.host_id, game.name, game.total_spots
    into game_host, game_name, capacity
  from public.games game
  where game.id::text = game_key;
  if not found then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if member_key <> game_host then
      perform public.enqueue_rally_notification(
        game_host, 'player_left', 'A player left your game',
        'A player left ' || coalesce(game_name, 'your game') || '.',
        game_key,
        'player-left:' || game_key || ':' || member_key::text || ':' || clock_timestamp()::text
      );
    end if;
    perform public.rally_issue_next_waitlist_offer(game_key);
    return old;
  end if;

  update public.rally_game_waitlist
  set status = 'accepted',
      accepted_at = coalesce(accepted_at, now()),
      offered_until = null
  where game_id = game_key
    and player_id = member_key
    and status in ('waiting', 'offered', 'approval_pending');
  get diagnostics updated_waitlist_count = row_count;
  if updated_waitlist_count > 0 then
    perform public.rally_issue_next_waitlist_offer(game_key);
  end if;

  select count(distinct attendee_id)::integer into attendees
  from (
    select coalesce(
      to_jsonb(participant) ->> 'user_id',
      to_jsonb(participant) ->> 'player_id',
      to_jsonb(participant) ->> 'profile_id'
    )::uuid as attendee_id
    from public.game_participants participant
    where coalesce(
      to_jsonb(participant) ->> 'game_id',
      to_jsonb(participant) ->> 'rally_game_id'
    ) = game_key
    union
    select entry.player_id
    from public.rally_game_waitlist entry
    where entry.game_id = game_key
      and (entry.status = 'approval_pending'
        or (entry.status = 'offered' and entry.offered_until > now()))
  ) attendees_union;
  effective_occupancy := coalesce(attendees, 0);

  if effective_occupancy >= coalesce(capacity, 0) then
    perform public.enqueue_rally_notification(
      game_host, 'game_full', 'Your game is full',
      coalesce(game_name, 'Your game') || ' has reached its player capacity.',
      game_key, 'game-full:' || game_key
    );
  end if;
  return new;
end;
$$;

revoke all on function public.notify_rally_participant_change() from public, anon, authenticated;

drop trigger if exists rally_notify_participant_insert on public.game_participants;
create trigger rally_notify_participant_insert
  after insert on public.game_participants
  for each row execute function public.notify_rally_participant_change();

drop trigger if exists rally_notify_participant_delete on public.game_participants;
create trigger rally_notify_participant_delete
  after delete on public.game_participants
  for each row execute function public.notify_rally_participant_change();

create or replace function public.remove_rally_waitlist_for_deleted_game()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.rally_game_waitlist
  where game_id = old.id::text;
  return old;
end;
$$;

revoke all on function public.remove_rally_waitlist_for_deleted_game()
  from public, anon, authenticated;

drop trigger if exists rally_remove_waitlist_for_deleted_game on public.games;
create trigger rally_remove_waitlist_for_deleted_game
  after delete on public.games
  for each row execute function public.remove_rally_waitlist_for_deleted_game();

create or replace function public.get_rally_game_availability()
returns table (
  game_id text,
  total_spots integer,
  joined_count integer,
  reserved_count integer,
  available_spots integer
)
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
begin
  if actor_id is null then raise exception 'Sign in to view game availability.'; end if;

  return query
  with eligible_games as (
    select game.id::text as id, game.host_id, game.visibility, game.total_spots,
           game.min_age, game.max_age, game.gender_eligibility
    from public.games game
    left join public.profiles profile on profile.id = actor_id
    left join private.rally_player_birth_dates birth on birth.user_id = actor_id
    where game.status::text = 'published'
      and game.starts_at > now()
      and (
        public.is_rally_admin()
        or game.host_id = actor_id
        or game.visibility = 'public'
        or (game.visibility = 'friends' and exists (
          select 1 from public.rally_friendships friendship
          where friendship.status = 'accepted'
            and ((friendship.user_low = game.host_id and friendship.user_high = actor_id)
              or (friendship.user_high = game.host_id and friendship.user_low = actor_id))
        ))
        or (game.visibility = 'invitees'
          and public.can_access_invite_only_rally_game(game.id::text))
      )
      and (
        public.is_rally_admin()
        or not public.is_rally_blocked_pair(actor_id, game.host_id)
      )
      and (
        public.is_rally_admin()
        or game.host_id = actor_id
        or (
          profile.gender is not null
          and birth.birth_date is not null
          and game.min_age is not null
          and game.max_age is not null
          and private.rally_age_on_date(birth.birth_date, current_date)
            between game.min_age and game.max_age
          and (game.gender_eligibility = 'all'
            or game.gender_eligibility = profile.gender)
        )
      )
  ),
  occupied as (
    select coalesce(
      to_jsonb(participant) ->> 'game_id',
      to_jsonb(participant) ->> 'rally_game_id'
    ) as id,
    count(distinct coalesce(
      to_jsonb(participant) ->> 'user_id',
      to_jsonb(participant) ->> 'player_id',
      to_jsonb(participant) ->> 'profile_id'
    ))::integer as joined
    from public.game_participants participant
    group by 1
  ),
  reservations as (
    select entry.game_id as id, count(*)::integer as reserved
    from public.rally_game_waitlist entry
    where entry.status = 'approval_pending'
      or (entry.status = 'offered' and entry.offered_until > now())
    group by entry.game_id
  )
  select eligible.id, coalesce(eligible.total_spots, 0)::integer,
         coalesce(occupied.joined, 0),
         coalesce(reservations.reserved, 0),
         greatest(
           0,
           coalesce(eligible.total_spots, 0)::integer
             - coalesce(occupied.joined, 0)
             - coalesce(reservations.reserved, 0)
         )
  from eligible_games eligible
  left join occupied on occupied.id = eligible.id
  left join reservations on reservations.id = eligible.id;
end;
$$;

revoke all on function public.get_rally_game_availability() from public, anon;
grant execute on function public.get_rally_game_availability() to authenticated;

create or replace function public.process_expired_rally_waitlist_offers()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  expired_game text;
  expired_count integer := 0;
  batch_expired_count integer := 0;
begin
  for expired_game in
    select distinct entry.game_id
    from public.rally_game_waitlist entry
    where entry.status = 'offered'
      and entry.offered_until <= now()
    order by entry.game_id
  loop
    perform 1 from public.games game
    where game.id::text = expired_game
    for update;
    update public.rally_game_waitlist
    set status = 'expired'
    where game_id = expired_game
      and status = 'offered'
      and offered_until <= now();
    get diagnostics batch_expired_count = row_count;
    expired_count := expired_count + batch_expired_count;
    perform public.rally_issue_next_waitlist_offer(expired_game);
  end loop;
  return expired_count;
end;
$$;

revoke all on function public.process_expired_rally_waitlist_offers()
  from public, anon, authenticated;

revoke all on function public.join_rally_game_waitlist(text) from public, anon;
revoke all on function public.get_my_rally_game_waitlist() from public, anon;
revoke all on function public.leave_rally_game_waitlist(uuid) from public, anon;
revoke all on function public.respond_rally_game_waitlist_offer(uuid, boolean)
  from public, anon;
grant execute on function public.join_rally_game_waitlist(text) to authenticated;
grant execute on function public.get_my_rally_game_waitlist() to authenticated;
grant execute on function public.leave_rally_game_waitlist(uuid) to authenticated;
grant execute on function public.respond_rally_game_waitlist_offer(uuid, boolean)
  to authenticated;

create extension if not exists pg_cron;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job
    where jobname in ('rally-game-approaching-notifications', 'rally-waitlist-offer-expiry')
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'rally-game-approaching-notifications',
    '*/15 * * * *',
    'select public.notify_rally_upcoming_games();'
  );
  perform cron.schedule(
    'rally-waitlist-offer-expiry',
    '* * * * *',
    'select public.process_expired_rally_waitlist_offers();'
  );
end
$$;

notify pgrst, 'reload schema';

commit;
