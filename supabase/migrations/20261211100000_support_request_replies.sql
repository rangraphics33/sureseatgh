-- Private two-way messages and audited staff replies for support requests.

begin;

create table if not exists public.support_request_messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.support_requests(id) on delete cascade,
  author_user_id uuid not null references auth.users(id) on delete restrict,
  message text not null check (length(btrim(message)) between 1 and 5000),
  created_at timestamptz not null default now()
);

create index if not exists support_request_messages_request_created_idx
  on public.support_request_messages(request_id, created_at);

alter table public.transport_notifications
  drop constraint if exists transport_notifications_event_type_check;
alter table public.transport_notifications
  add constraint transport_notifications_event_type_check check (event_type in (
    'booking_confirmed', 'booking_cancelled', 'booking_expired',
    'boarding_verified', 'completion_requested', 'journey_completed',
    'departure_updated', 'departure_cancelled',
    'support_request_created', 'support_request_reply'
  ));

alter table public.support_request_messages enable row level security;
revoke all on public.support_request_messages from public, anon, authenticated;
grant select on public.support_request_messages to authenticated;

create policy support_request_messages_read_participant_or_staff
on public.support_request_messages for select to authenticated
using (
  exists (
    select 1 from public.support_requests r
    where r.id = request_id
      and (
        r.user_id = auth.uid()
        or public.current_user_has_role('administrator')
        or public.current_user_has_role('super_admin')
        or public.current_user_has_permission('support.manage')
      )
  )
);

create or replace function public.notify_support_request_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request_id uuid;
  v_passenger_id uuid;
  v_actor_id uuid;
  v_source_key text;
  v_event_type text;
  v_title text;
  v_message text;
  v_recipient_id uuid;
begin
  v_request_id := case when tg_table_name = 'support_requests' then new.id else new.request_id end;
  v_actor_id := case when tg_table_name = 'support_requests' then new.user_id else new.author_user_id end;
  select r.user_id into v_passenger_id from public.support_requests r where r.id = v_request_id;
  if v_passenger_id is null then return new; end if;

  if tg_table_name = 'support_requests' then
    v_source_key := 'support:' || v_request_id || ':created:';
    v_event_type := 'support_request_created';
    v_title := 'New passenger support request';
    v_message := 'A new support request is waiting for review.';
  else
    v_source_key := 'support:' || v_request_id || ':reply:' || new.id || ':';
    v_event_type := 'support_request_reply';
    v_title := 'Support request reply';
    v_message := 'A passenger or support agent replied to a support request.';
  end if;

  if v_actor_id <> v_passenger_id then
    insert into public.transport_notifications(recipient_user_id, source_key, event_type, title, message)
    values (v_passenger_id, v_source_key || v_passenger_id, v_event_type, v_title, v_message)
    on conflict (source_key) do nothing;
  end if;

  for v_recipient_id in
    select distinct ur.user_id
    from public.user_roles ur
    where ur.user_id <> v_actor_id
      and (ur.role in ('administrator', 'super_admin') or (
        ur.role = 'staff' and exists (
          select 1 from public.staff_permission_assignments spa
          where spa.staff_user_id = ur.user_id and spa.permission_code = 'support.manage'
        )
      ))
  loop
    if v_recipient_id <> v_passenger_id then
      insert into public.transport_notifications(recipient_user_id, source_key, event_type, title, message)
      values (v_recipient_id, v_source_key || v_recipient_id, v_event_type, v_title, v_message)
      on conflict (source_key) do nothing;
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists support_requests_notify_staff on public.support_requests;
create trigger support_requests_notify_staff
after insert on public.support_requests
for each row execute function public.notify_support_request_participants();

drop trigger if exists support_request_messages_notify_participants on public.support_request_messages;
create trigger support_request_messages_notify_participants
after insert on public.support_request_messages
for each row execute function public.notify_support_request_participants();

create or replace function public.reply_to_support_request(
  p_request_id uuid,
  p_message text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.support_requests%rowtype;
  v_staff boolean;
  v_message_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in to reply to a support request.' using errcode = '42501';
  end if;
  if p_message is null or length(btrim(p_message)) not between 1 and 5000 then
    raise exception 'Reply must contain between 1 and 5,000 characters.' using errcode = '22023';
  end if;

  v_staff := public.current_user_has_role('administrator')
    or public.current_user_has_role('super_admin')
    or public.current_user_has_permission('support.manage');

  select * into v_request
  from public.support_requests r
  where r.id = p_request_id
  for update;
  if not found then
    raise exception 'Support request not found.' using errcode = 'P0002';
  end if;
  if not v_staff and v_request.user_id <> auth.uid() then
    raise exception 'You cannot reply to this support request.' using errcode = '42501';
  end if;
  if v_staff and v_request.user_id = auth.uid() then
    raise exception 'You cannot reply as staff to your own support request.' using errcode = '42501';
  end if;
  if v_request.status = 'closed' then
    raise exception 'This support request is closed.' using errcode = '23514';
  end if;

  insert into public.support_request_messages(request_id, author_user_id, message)
  values (p_request_id, auth.uid(), btrim(p_message))
  returning id into v_message_id;

  if v_staff then
    update public.support_requests set status = 'in_progress'
    where id = p_request_id and status = 'open';
    perform public.write_audit_log(
      'support_request.staff_reply', v_request.user_id,
      jsonb_build_object('request_id', p_request_id, 'message_id', v_message_id)
    );
  elsif v_request.status = 'resolved' then
    update public.support_requests set status = 'open' where id = p_request_id;
  end if;
  return v_message_id;
end;
$$;

revoke all on function public.reply_to_support_request(uuid, text) from public, anon;
grant execute on function public.reply_to_support_request(uuid, text) to authenticated;
revoke all on function public.notify_support_request_participants() from public, anon, authenticated;

commit;
