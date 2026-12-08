begin;

create or replace function public.enforce_rally_game_invitation_acceptance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  participant jsonb := to_jsonb(new);
  game_id_text text := coalesce(
    participant ->> 'game_id',
    participant ->> 'rally_game_id'
  );
  member_id_text text := coalesce(
    participant ->> 'user_id',
    participant ->> 'player_id',
    participant ->> 'profile_id'
  );
  host_id uuid;
  game_visibility text;
  member_id uuid;
begin
  if game_id_text is null or member_id_text is null then
    raise exception 'Could not verify the game participant.';
  end if;

  member_id := member_id_text::uuid;

  select game.host_id, game.visibility
    into host_id, game_visibility
  from public.games game
  where game.id::text = game_id_text;

  if not found then
    raise exception 'This game no longer exists.';
  end if;

  if game_visibility = 'invitees'
    and host_id <> member_id
    and not exists (
      select 1
      from public.rally_game_invitations invitation
      where invitation.game_id = game_id_text
        and invitation.invitee_id = member_id
        and invitation.status = 'accepted'
    )
    and not exists (
      select 1
      from public.rally_game_join_requests request
      where request.game_id = game_id_text
        and request.player_id = member_id
        and request.status = 'accepted'
    )
  then
    raise exception 'Accept the game invitation before joining.';
  end if;

  return new;
end;
$$;

drop trigger if exists zz_enforce_rally_game_invitation_acceptance
  on public.game_participants;
create trigger zz_enforce_rally_game_invitation_acceptance
  before insert or update on public.game_participants
  for each row
  execute function public.enforce_rally_game_invitation_acceptance();

revoke all on function public.enforce_rally_game_invitation_acceptance()
  from public, anon, authenticated;

create or replace function public.respond_rally_game_invite(
  p_invite_id uuid,
  p_accept boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  invitation public.rally_game_invitations%rowtype;
  game_arg_type text;
  game_join_mode text;
begin
  if actor_id is null then
    raise exception 'Sign in to respond to a game invitation.';
  end if;

  select * into invitation
  from public.rally_game_invitations
  where invite_id = p_invite_id
  for update;
  if not found or invitation.invitee_id <> actor_id then
    raise exception 'This invitation is not available to your account.';
  end if;
  if invitation.status <> 'pending' then
    raise exception 'This invitation has already been answered.';
  end if;

  if p_accept then
    select game.join_mode into game_join_mode
    from public.games game
    where game.id::text = invitation.game_id
      and game.status::text = 'published'
      and game.starts_at > now();
    if not found then
      raise exception 'This game is no longer available to join.';
    end if;
    if not exists (
      select 1
      from public.rally_friendships friendship
      where friendship.status = 'accepted'
        and (
          (friendship.user_low = invitation.host_id and friendship.user_high = actor_id)
          or (friendship.user_high = invitation.host_id and friendship.user_low = actor_id)
        )
    ) then
      raise exception 'You must still be an accepted friend of the host to accept this invitation.';
    end if;

    if not public.is_rally_game_participant(invitation.game_id, actor_id) then
      select argument_type::regtype::text
        into game_arg_type
      from (
        select proc.proargtypes[0] as argument_type
        from pg_proc proc
        join pg_namespace ns on ns.oid = proc.pronamespace
        where ns.nspname = 'public'
          and proc.proname = 'join_game'
          and proc.pronargs = 1
          and proc.proargnames[1] = 'p_game_id'
        order by case proc.proargtypes[0]
          when 'uuid'::regtype::oid then 0
          when 'text'::regtype::oid then 1
          else 2
        end
        limit 1
      ) rpc_signature;

      if game_arg_type is null then
        raise exception 'The existing join_game(p_game_id) RPC was not found. Cannot accept invite safely.';
      end if;

      if game_join_mode = 'approval' then
        insert into public.rally_game_join_requests as existing
          (game_id, player_id, status, requested_at, responded_at)
        values (invitation.game_id, actor_id, 'accepted', now(), now())
        on conflict (game_id, player_id) do update
          set status = 'accepted',
              requested_at = now(),
              responded_at = now()
          where existing.status in ('pending', 'declined', 'accepted');
      end if;

      update public.rally_game_invitations
      set status = 'accepted', responded_at = now()
      where invite_id = p_invite_id;

      execute format('select public.join_game($1::%s)', game_arg_type)
        using invitation.game_id;
      if not public.is_rally_game_participant(invitation.game_id, actor_id) then
        raise exception 'The game join did not complete, so this invitation remains pending.';
      end if;

    else
      update public.rally_game_invitations
      set status = 'accepted', responded_at = now()
      where invite_id = p_invite_id;
    end if;

    return jsonb_build_object('accepted', true, 'joined', true, 'game_id', invitation.game_id);
  end if;

  update public.rally_game_invitations
  set status = 'declined', responded_at = now()
  where invite_id = p_invite_id;
  return jsonb_build_object('accepted', false, 'joined', false, 'game_id', invitation.game_id);
end;
$$;

revoke all on function public.respond_rally_game_invite(uuid, boolean)
  from public, anon;
grant execute on function public.respond_rally_game_invite(uuid, boolean)
  to authenticated;

notify pgrst, 'reload schema';

commit;
