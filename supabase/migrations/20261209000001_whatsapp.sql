-- WhatsApp Business channel (Meta Cloud API). Shares businesses, pricing, memberships, audit and
-- notifications with the email channel. Each table keeps the full record in `data` (jsonb) plus the
-- columns the database needs to enforce the rules itself: business isolation, the turn state
-- machine, immutable draft versions, hash-bound approvals and guarded sends.
--
-- Writes come only from Edge Functions (service role). Signed-in dashboard users read under RLS and
-- change things through the authenticated API, which re-checks their role.

-- ---------------------------------------------------------------------------
-- Global WhatsApp settings (single row)
-- ---------------------------------------------------------------------------
create table public.wa_settings (
  id integer primary key default 1 check (id = 1),
  sending_mode text not null default 'sandbox' check (sending_mode in ('sandbox','live')),
  live_authorised_by uuid references auth.users(id),
  live_authorised_at timestamptz,
  kill_switch boolean not null default false,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint wa_live_requires_authorisation check (sending_mode = 'sandbox' or (live_authorised_by is not null and live_authorised_at is not null))
);
insert into public.wa_settings (id, data) values (1, '{"sendingMode":"sandbox","killSwitch":false,"analysePhotos":false,"transcribeVoiceNotes":false,"approvalTtlMinutes":120}');

-- Per-business automation mode and permissions. Mode 1 (draft-only) is the default for everyone.
create table public.wa_automation_settings (
  business_id uuid primary key references public.businesses(id),
  mode smallint not null default 1 check (mode in (1,2,3)),
  paused boolean not null default false,
  mode_authorised_by uuid references auth.users(id),
  mode_authorised_at timestamptz,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  constraint wa_auto_mode_requires_owner check (mode = 1 or (mode_authorised_by is not null and mode_authorised_at is not null))
);

-- ---------------------------------------------------------------------------
-- Numbers, contacts, conversations, messages
-- ---------------------------------------------------------------------------
create table public.wa_numbers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  phone_number_id text not null unique,
  waba_id text not null,
  display_phone text not null,
  coexistence boolean not null default false,
  authorised boolean not null default false,
  send_enabled boolean not null default false,
  status text not null default 'pending' check (status in ('pending','connected','token_expired','restricted','disconnected','error')),
  data jsonb not null,
  constraint wa_send_requires_read check (not send_enabled or authorised)
);

-- System-user access tokens live in Supabase Vault (see the *_wa_vault migration), never here.
create table public.wa_number_secrets (
  number_id uuid primary key references public.wa_numbers(id),
  vault_secret_id uuid not null,
  updated_at timestamptz not null default now()
);

create table public.wa_contacts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  wa_id text not null,
  opted_out boolean not null default false,
  ai_paused boolean not null default false,
  data jsonb not null,
  created_at timestamptz not null default now(),
  unique (business_id, wa_id)
);

create table public.wa_conversations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  number_id uuid not null references public.wa_numbers(id),
  contact_id uuid not null references public.wa_contacts(id),
  stage text not null default 'new_enquiry',
  priority text not null default 'normal',
  control text not null default 'ai' check (control in ('ai','draft_only','manual')),
  assigned_to uuid references auth.users(id),
  last_inbound_at timestamptz,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (number_id, contact_id)
);
create index wa_conversations_business on public.wa_conversations (business_id, last_inbound_at desc);

create table public.wa_messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  conversation_id uuid not null references public.wa_conversations(id),
  number_id uuid not null references public.wa_numbers(id),
  direction text not null check (direction in ('inbound','outbound')),
  author text not null,
  wamid text,
  at timestamptz not null,
  data jsonb not null,
  unique (number_id, wamid)
);
create index wa_messages_conversation on public.wa_messages (conversation_id, at);
create index wa_messages_wamid on public.wa_messages (wamid);

-- Business consistency: a conversation's number and contact belong to its business, and a message
-- belongs to its conversation's business and number. Data can never be filed under the wrong business.
create or replace function public.wa_business_consistency() returns trigger language plpgsql security definer set search_path = public as $$
declare b uuid; n uuid;
begin
  if tg_table_name = 'wa_conversations' then
    if tg_op = 'UPDATE' and (new.business_id <> old.business_id or new.number_id <> old.number_id or new.contact_id <> old.contact_id) then
      raise exception 'conversation business, number and contact cannot change';
    end if;
    if (select business_id from public.wa_numbers where id = new.number_id) <> new.business_id then raise exception 'number belongs to another business'; end if;
    if (select business_id from public.wa_contacts where id = new.contact_id) <> new.business_id then raise exception 'contact belongs to another business'; end if;
  elsif tg_table_name in ('wa_messages', 'wa_turns', 'wa_drafts', 'wa_follow_ups') then
    select business_id, number_id into b, n from public.wa_conversations where id = new.conversation_id;
    if b is null then raise exception 'conversation not found'; end if;
    if b <> new.business_id then raise exception 'record business does not match its conversation'; end if;
    if tg_table_name = 'wa_messages' then
      if n <> (to_jsonb(new)->>'number_id')::uuid then raise exception 'message number does not match its conversation'; end if;
    end if;
  end if;
  return new;
end $$;
create trigger wa_conversations_consistency before insert or update on public.wa_conversations for each row execute function public.wa_business_consistency();
create trigger wa_messages_consistency before insert or update on public.wa_messages for each row execute function public.wa_business_consistency();

-- ---------------------------------------------------------------------------
-- Turns (one batch of customer messages, or one business-initiated message) and their state machine
-- (mirrors src/core/wa/state-machine.ts — a test checks they are identical)
-- ---------------------------------------------------------------------------
create table public.wa_turn_transitions (
  from_state text not null,
  to_state text not null,
  primary key (from_state, to_state)
);
insert into public.wa_turn_transitions (from_state, to_state) values
  ('received','awaiting_more_messages'),('received','queued'),('received','no_reply_required'),('received','human_takeover'),('received','automation_paused'),('received','closed'),
  ('awaiting_more_messages','queued'),('awaiting_more_messages','superseded'),('awaiting_more_messages','human_takeover'),('awaiting_more_messages','automation_paused'),('awaiting_more_messages','no_reply_required'),('queued','analysing'),
  ('queued','superseded'),('queued','human_takeover'),('queued','automation_paused'),('queued','no_reply_required'),('analysing','classified'),('analysing','queued'),
  ('analysing','awaiting_approval'),('analysing','superseded'),('analysing','human_takeover'),('analysing','automation_paused'),('analysing','no_reply_required'),('classified','response_generated'),
  ('classified','awaiting_approval'),('classified','no_reply_required'),('classified','superseded'),('classified','human_takeover'),('classified','automation_paused'),('response_generated','compliance_checked'),
  ('response_generated','awaiting_approval'),('response_generated','superseded'),('response_generated','human_takeover'),('response_generated','automation_paused'),('compliance_checked','awaiting_approval'),('compliance_checked','automatically_authorised'),
  ('compliance_checked','superseded'),('compliance_checked','human_takeover'),('compliance_checked','automation_paused'),('awaiting_approval','approved'),('awaiting_approval','queued'),('awaiting_approval','superseded'),
  ('awaiting_approval','human_takeover'),('awaiting_approval','automation_paused'),('awaiting_approval','no_reply_required'),('awaiting_approval','closed'),('approved','queued_for_sending'),('approved','awaiting_approval'),
  ('approved','superseded'),('approved','human_takeover'),('automatically_authorised','queued_for_sending'),('automatically_authorised','awaiting_approval'),('automatically_authorised','superseded'),('automatically_authorised','human_takeover'),
  ('automatically_authorised','automation_paused'),('queued_for_sending','sending'),('queued_for_sending','awaiting_approval'),('queued_for_sending','failed'),('queued_for_sending','superseded'),('queued_for_sending','human_takeover'),
  ('queued_for_sending','automation_paused'),('sending','sent'),('sending','sent_sandbox'),('sending','failed'),('sent','closed'),('sent_sandbox','closed'),
  ('failed','queued_for_sending'),('failed','awaiting_approval'),('failed','closed'),('failed','human_takeover'),('human_takeover','queued'),('human_takeover','awaiting_approval'),
  ('human_takeover','closed'),('automation_paused','queued'),('automation_paused','awaiting_approval'),('automation_paused','human_takeover'),('automation_paused','closed'),('no_reply_required','queued'),
  ('no_reply_required','awaiting_approval'),('no_reply_required','closed'),('superseded','closed');

create table public.wa_turns (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  conversation_id uuid not null references public.wa_conversations(id),
  kind text not null check (kind in ('reply','system')),
  state text not null default 'received',
  ready_at timestamptz not null,
  last_message_at timestamptz not null,
  lease_owner text,
  lease_until timestamptz,
  data jsonb not null,
  state_changed_at timestamptz not null default now(),
  state_changed_by text not null default 'system'
);
create index wa_turns_conversation on public.wa_turns (conversation_id, last_message_at desc);
create index wa_turns_state on public.wa_turns (state, ready_at);
create trigger wa_turns_consistency before insert or update of business_id, conversation_id on public.wa_turns for each row execute function public.wa_business_consistency();

create or replace function public.wa_enforce_turn_transition() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.state not in (select from_state from public.wa_turn_transitions union select to_state from public.wa_turn_transitions) then
      raise exception 'unknown turn state %', new.state;
    end if;
    return new;
  end if;
  if new.business_id <> old.business_id or new.conversation_id <> old.conversation_id or new.kind <> old.kind then raise exception 'turn identity cannot change'; end if;
  if new.state = old.state then return new; end if;
  if not exists (select 1 from public.wa_turn_transitions where from_state = old.state and to_state = new.state) then
    raise exception 'illegal turn state transition % -> %', old.state, new.state;
  end if;
  new.state_changed_at := now();
  insert into public.audit_log (actor, business_id, entity, entity_id, action, detail)
  values (new.state_changed_by, new.business_id, 'wa_turn', new.id::text, 'state:' || new.state, jsonb_build_object('from', old.state));
  return new;
end $$;
create trigger wa_turn_state_machine before insert or update on public.wa_turns for each row execute function public.wa_enforce_turn_transition();

-- ---------------------------------------------------------------------------
-- Drafts and immutable versions
-- ---------------------------------------------------------------------------
create table public.wa_drafts (
  id uuid primary key default gen_random_uuid(),
  turn_id uuid not null unique references public.wa_turns(id),
  conversation_id uuid not null references public.wa_conversations(id),
  business_id uuid not null references public.businesses(id),
  current_version_id uuid,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create trigger wa_drafts_consistency before insert or update of business_id, conversation_id on public.wa_drafts for each row execute function public.wa_business_consistency();

create table public.wa_draft_versions (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.wa_drafts(id),
  version integer not null,
  author text not null,
  final jsonb not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  blocks text[] not null default '{}',
  warnings text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (draft_id, version)
);
alter table public.wa_drafts add constraint wa_drafts_current_version foreign key (current_version_id) references public.wa_draft_versions(id) deferrable initially deferred;

create or replace function public.wa_version_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare num record; conv record;
begin
  if tg_op <> 'INSERT' then raise exception 'draft versions are immutable'; end if;
  -- The message must go out from the conversation's own number to the conversation's own customer.
  select c.number_id, c.business_id, k.wa_id into conv from public.wa_drafts d join public.wa_conversations c on c.id = d.conversation_id join public.wa_contacts k on k.id = c.contact_id where d.id = new.draft_id;
  select * into num from public.wa_numbers where id = conv.number_id;
  if (new.final->>'numberId')::uuid <> conv.number_id then raise exception 'message must be sent from the conversation''s number'; end if;
  if new.final->>'to' <> conv.wa_id then raise exception 'message recipient must be the conversation''s customer'; end if;
  return new;
end $$;
create trigger wa_draft_versions_guard before insert or update or delete on public.wa_draft_versions for each row execute function public.wa_version_guard();

create or replace function public.wa_draft_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.current_version_id is not null and not exists (select 1 from public.wa_draft_versions where id = new.current_version_id and draft_id = new.id) then
    raise exception 'current version must belong to this draft';
  end if;
  return new;
end $$;
create constraint trigger wa_drafts_current_guard after insert or update on public.wa_drafts deferrable initially deferred for each row execute function public.wa_draft_guard();

-- Creates or replaces a draft and adds its new version in one transaction.
create or replace function public.wa_save_draft(d jsonb, v jsonb) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.wa_drafts (id, turn_id, conversation_id, business_id, current_version_id, data)
  values ((d->>'id')::uuid, (d->>'turnId')::uuid, (d->>'conversationId')::uuid, (d->>'businessId')::uuid, null, d)
  on conflict (id) do update set data = excluded.data;
  insert into public.wa_draft_versions (id, draft_id, version, author, final, content_hash, blocks, warnings, created_at)
  values ((v->>'id')::uuid, (v->>'draftId')::uuid, (v->>'version')::int, v->>'author', v->'final', v->>'contentHash',
          array(select jsonb_array_elements_text(coalesce(v->'blocks','[]'))), array(select jsonb_array_elements_text(coalesce(v->'warnings','[]'))), (v->>'createdAt')::timestamptz);
  update public.wa_drafts set current_version_id = (d->>'currentVersionId')::uuid where id = (d->>'id')::uuid;
end $$;
revoke all on function public.wa_save_draft(jsonb, jsonb) from public, anon, authenticated;

create table public.wa_quotes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  turn_id uuid not null references public.wa_turns(id),
  data jsonb not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Approvals: bound to one version's content hash. A person needs approver rights for the business;
-- "automation" approvals need an owner-authorised mode 2/3 and the kill switch off.
-- ---------------------------------------------------------------------------
create table public.wa_approvals (
  id uuid primary key default gen_random_uuid(),
  draft_version_id uuid not null references public.wa_draft_versions(id),
  content_hash text not null,
  approved_by text not null,
  approved_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  conversation_fingerprint text not null,
  data jsonb not null
);
create unique index wa_approvals_one_active on public.wa_approvals (draft_version_id) where revoked_at is null;

create or replace function public.wa_approval_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare v record; a record;
begin
  if tg_op = 'DELETE' then raise exception 'approvals cannot be deleted'; end if;
  if tg_op = 'UPDATE' then
    if new.draft_version_id <> old.draft_version_id or new.content_hash <> old.content_hash or new.approved_by <> old.approved_by
       or new.approved_at <> old.approved_at or new.expires_at <> old.expires_at or new.conversation_fingerprint <> old.conversation_fingerprint
       or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then
      raise exception 'approvals cannot be altered, only revoked';
    end if;
    return new;
  end if;
  select dv.id, dv.content_hash, dv.blocks, d.current_version_id, d.business_id into v
    from public.wa_draft_versions dv join public.wa_drafts d on d.id = dv.draft_id where dv.id = new.draft_version_id;
  if v.id is null then raise exception 'draft version not found'; end if;
  if v.current_version_id <> v.id then raise exception 'only the current draft version can be approved'; end if;
  if new.content_hash <> v.content_hash then raise exception 'approval hash does not match draft version'; end if;
  if coalesce(array_length(v.blocks, 1), 0) > 0 then raise exception 'draft version has unresolved blocks'; end if;
  if new.expires_at <= now() then raise exception 'approval already expired'; end if;
  if new.approved_by = 'automation' then
    if (select kill_switch from public.wa_settings where id = 1) then raise exception 'WhatsApp automation is stopped (kill switch)'; end if;
    select * into a from public.wa_automation_settings where business_id = v.business_id;
    -- Safety guidance may be sent automatically only where the owner has approved the fixed safety texts.
    if not (coalesce((a.data->>'sendSafetyGuidanceImmediately')::boolean, false) and coalesce((a.data->>'safetyTextsApproved')::boolean, false)
            and (select author from public.wa_draft_versions where id = new.draft_version_id) = 'system'
            and (select final->'actions' from public.wa_draft_versions where id = new.draft_version_id) = '["safety_guidance"]'::jsonb) then
      if a.business_id is null or a.mode < 2 or a.mode_authorised_at is null then raise exception 'automatic sending is not authorised for this business'; end if;
      if a.paused then raise exception 'AI is paused for this business'; end if;
    end if;
  elsif new.approved_by !~ '^[0-9a-f-]{36}$' or not public.user_has_role(new.approved_by::uuid, v.business_id, 'approver') then
    raise exception 'approver lacks permission for this business';
  end if;
  return new;
end $$;
create trigger wa_approvals_guard before insert or update or delete on public.wa_approvals for each row execute function public.wa_approval_guard();

-- ---------------------------------------------------------------------------
-- Send records: one per version, one per idempotency key. An accepted send is final.
-- ---------------------------------------------------------------------------
create table public.wa_send_records (
  id uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.wa_approvals(id),
  draft_version_id uuid not null unique references public.wa_draft_versions(id),
  idempotency_key text not null unique,
  status text not null default 'claimed' check (status in ('claimed','submitted','accepted','simulated','failed','unknown')),
  wamid text,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.wa_send_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare a record; c record; s record;
begin
  if tg_op = 'DELETE' then raise exception 'send records cannot be deleted'; end if;
  select * into s from public.wa_settings where id = 1;
  if tg_op = 'UPDATE' then
    if old.status = 'accepted' and new.status <> 'accepted' then raise exception 'an accepted send cannot be changed'; end if;
    if new.draft_version_id <> old.draft_version_id or new.approval_id <> old.approval_id or new.idempotency_key <> old.idempotency_key then
      raise exception 'send record identity cannot change';
    end if;
    if new.status = 'accepted' and new.wamid is null then raise exception 'accepted sends need a WhatsApp message id'; end if;
    if new.status = 'accepted' and old.status <> 'accepted' and s.sending_mode <> 'live' then raise exception 'live WhatsApp sending is not authorised'; end if;
    new.updated_at := now();
    return new;
  end if;
  select ap.*, dv.content_hash as version_hash, dv.final, d.current_version_id, d.conversation_id into a
    from public.wa_approvals ap join public.wa_draft_versions dv on dv.id = ap.draft_version_id join public.wa_drafts d on d.id = dv.draft_id
    where ap.id = new.approval_id;
  if a.id is null then raise exception 'no approval for send'; end if;
  if a.draft_version_id <> new.draft_version_id then raise exception 'approval is for a different draft version'; end if;
  if a.revoked_at is not null then raise exception 'approval revoked'; end if;
  if a.expires_at <= now() then raise exception 'approval expired'; end if;
  if a.content_hash <> a.version_hash then raise exception 'approved content does not match draft version'; end if;
  if a.current_version_id <> new.draft_version_id then raise exception 'not the current draft version'; end if;
  if a.approved_by = 'automation' and s.kill_switch then raise exception 'WhatsApp automation is stopped (kill switch)'; end if;
  select k.opted_out, n.authorised, n.send_enabled into c from public.wa_conversations cv join public.wa_contacts k on k.id = cv.contact_id join public.wa_numbers n on n.id = cv.number_id where cv.id = a.conversation_id;
  if c.opted_out and a.final->'actions' <> '["opt_out_confirmation"]'::jsonb then raise exception 'customer has opted out of WhatsApp messages'; end if;
  if not (c.authorised and c.send_enabled) then raise exception 'sending is not enabled for this number'; end if;
  return new;
end $$;
create trigger wa_send_records_guard before insert or update or delete on public.wa_send_records for each row execute function public.wa_send_guard();

-- ---------------------------------------------------------------------------
-- Templates, follow-ups, documents, feedback
-- ---------------------------------------------------------------------------
create table public.wa_templates (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  name text not null check (name ~ '^[a-z0-9_]{1,512}$'),
  language text not null,
  category text not null check (category in ('MARKETING','UTILITY','AUTHENTICATION')),
  meta_status text not null default 'DRAFT' check (meta_status in ('DRAFT','PENDING','APPROVED','REJECTED','PAUSED','DISABLED')),
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (business_id, name, language)
);

create table public.wa_follow_ups (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  conversation_id uuid not null references public.wa_conversations(id),
  status text not null check (status in ('scheduled','drafted','cancelled','done')),
  due_at timestamptz not null,
  data jsonb not null
);
create index wa_follow_ups_due on public.wa_follow_ups (status, due_at);
create trigger wa_follow_ups_consistency before insert or update on public.wa_follow_ups for each row execute function public.wa_business_consistency();

-- Issued documents (waste transfer notes, invoices…) that may be sent over WhatsApp. Imported from
-- the source system; files themselves stay in storage, referenced by hash.
create table public.wa_documents (
  ref text primary key,
  business_id uuid not null references public.businesses(id),
  data jsonb not null
);

create table public.wa_feedback (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  draft_id uuid not null references public.wa_drafts(id),
  status text not null check (status in ('suggested','accepted','dismissed')),
  data jsonb not null,
  at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Audit configuration changes
-- ---------------------------------------------------------------------------
create or replace function public.wa_audit_change() returns trigger language plpgsql security definer set search_path = public as $$
declare j jsonb := to_jsonb(new);
begin
  insert into public.audit_log (actor, business_id, entity, entity_id, action, detail)
  values (coalesce(auth.uid()::text, 'system'), (j->>'business_id')::uuid, tg_table_name, coalesce(j->>'id', j->>'business_id', '1'), lower(tg_op),
          jsonb_build_object('before', case when tg_op = 'UPDATE' then to_jsonb(old) end, 'after', j));
  return new;
end $$;
create trigger wa_audit_settings after update on public.wa_settings for each row execute function public.wa_audit_change();
create trigger wa_audit_automation after insert or update on public.wa_automation_settings for each row execute function public.wa_audit_change();
create trigger wa_audit_numbers after insert or update of authorised, send_enabled, status, business_id on public.wa_numbers for each row execute function public.wa_audit_change();
create trigger wa_audit_templates after insert or update on public.wa_templates for each row execute function public.wa_audit_change();
create trigger wa_audit_contacts after update of opted_out, ai_paused on public.wa_contacts for each row execute function public.wa_audit_change();

-- ---------------------------------------------------------------------------
-- Row-level security: read by role within the business; no client writes.
-- ---------------------------------------------------------------------------
alter table public.wa_settings enable row level security;
alter table public.wa_automation_settings enable row level security;
alter table public.wa_numbers enable row level security;
alter table public.wa_number_secrets enable row level security;
alter table public.wa_contacts enable row level security;
alter table public.wa_conversations enable row level security;
alter table public.wa_messages enable row level security;
alter table public.wa_turn_transitions enable row level security;
alter table public.wa_turns enable row level security;
alter table public.wa_drafts enable row level security;
alter table public.wa_draft_versions enable row level security;
alter table public.wa_quotes enable row level security;
alter table public.wa_approvals enable row level security;
alter table public.wa_send_records enable row level security;
alter table public.wa_templates enable row level security;
alter table public.wa_follow_ups enable row level security;
alter table public.wa_documents enable row level security;
alter table public.wa_feedback enable row level security;

create policy wa_settings_read on public.wa_settings for select to authenticated using (exists (select 1 from public.business_members where user_id = auth.uid()));
create policy wa_automation_read on public.wa_automation_settings for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_numbers_read on public.wa_numbers for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_contacts_read on public.wa_contacts for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_conversations_read on public.wa_conversations for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_messages_read on public.wa_messages for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_transitions_read on public.wa_turn_transitions for select to authenticated using (true);
create policy wa_turns_read on public.wa_turns for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_drafts_read on public.wa_drafts for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_versions_read on public.wa_draft_versions for select to authenticated using (exists (select 1 from public.wa_drafts d where d.id = draft_id and public.has_role(d.business_id, 'viewer')));
create policy wa_quotes_read on public.wa_quotes for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_approvals_read on public.wa_approvals for select to authenticated using (exists (select 1 from public.wa_draft_versions v join public.wa_drafts d on d.id = v.draft_id where v.id = draft_version_id and public.has_role(d.business_id, 'viewer')));
create policy wa_sends_read on public.wa_send_records for select to authenticated using (exists (select 1 from public.wa_draft_versions v join public.wa_drafts d on d.id = v.draft_id where v.id = draft_version_id and public.has_role(d.business_id, 'viewer')));
create policy wa_templates_read on public.wa_templates for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_follow_ups_read on public.wa_follow_ups for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_documents_read on public.wa_documents for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy wa_feedback_read on public.wa_feedback for select to authenticated using (public.has_role(business_id, 'owner'));

-- Explicit privileges (no reliance on default privileges).
grant select, insert, update, delete on public.wa_settings, public.wa_automation_settings, public.wa_numbers, public.wa_number_secrets, public.wa_contacts,
  public.wa_conversations, public.wa_messages, public.wa_turn_transitions, public.wa_turns, public.wa_drafts, public.wa_draft_versions, public.wa_quotes,
  public.wa_approvals, public.wa_send_records, public.wa_templates, public.wa_follow_ups, public.wa_documents, public.wa_feedback to service_role;
grant execute on function public.wa_save_draft(jsonb, jsonb) to service_role;
grant select on public.wa_settings, public.wa_automation_settings, public.wa_numbers, public.wa_contacts, public.wa_conversations, public.wa_messages,
  public.wa_turn_transitions, public.wa_turns, public.wa_drafts, public.wa_draft_versions, public.wa_quotes, public.wa_approvals, public.wa_send_records,
  public.wa_templates, public.wa_follow_ups, public.wa_documents, public.wa_feedback to authenticated;
revoke all on public.wa_number_secrets from authenticated, anon;
revoke all on public.wa_settings, public.wa_automation_settings, public.wa_numbers, public.wa_contacts, public.wa_conversations, public.wa_messages,
  public.wa_turn_transitions, public.wa_turns, public.wa_drafts, public.wa_draft_versions, public.wa_quotes, public.wa_approvals, public.wa_send_records,
  public.wa_templates, public.wa_follow_ups, public.wa_documents, public.wa_feedback from anon;
