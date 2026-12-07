-- Mailroom: multi-business AI email drafting with mandatory human approval.
-- Security model:
--   * Authenticated users can READ data for businesses they belong to (RLS).
--   * Owners can edit business configuration (profiles, knowledge, pricing) directly; every change is versioned.
--   * All workflow writes (ingest, drafts, approvals, sending) go through Edge Functions using the service role,
--     which re-check membership in code. Triggers below re-enforce the critical invariants in the database
--     so that even service-role code cannot send without a matching, unexpired approval.

-- gen_random_uuid() is built into PostgreSQL 13+; no extension required.

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.email_state as enum (
  'received','queued_for_analysis','analysing','classified','draft_generated','awaiting_approval',
  'owner_input_required','editing','approved','queued_for_sending','sending','sent','sent_sandbox',
  'sending_failed','rejected','snoozed','no_reply_required','closed'
);
create type public.priority as enum ('critical','high','normal','low');
create type public.member_role as enum ('viewer','approver','owner');
create type public.send_status as enum ('claimed','submitted','confirmed','simulated','failed','unknown');
create type public.review_category as enum ('ready_for_approval','minor_clarification','owner_input_required','high_risk','insufficient_information');

-- ---------------------------------------------------------------------------
-- Settings (singleton)
-- ---------------------------------------------------------------------------
create table public.app_settings (
  id smallint primary key default 1 check (id = 1),
  sending_mode text not null default 'sandbox' check (sending_mode in ('sandbox','live')),
  live_sending_authorised_by uuid references auth.users(id),
  live_sending_authorised_at timestamptz,
  ai_paused boolean not null default false,
  monthly_ai_budget_pence integer not null default 5000 check (monthly_ai_budget_pence >= 0),
  approval_ttl_minutes integer not null default 1440 check (approval_ttl_minutes between 5 and 10080),
  historical_import_approved boolean not null default false,
  analyse_images boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint live_requires_authorisation check (sending_mode = 'sandbox' or (live_sending_authorised_by is not null and live_sending_authorised_at is not null))
);
insert into public.app_settings (id) values (1);

-- ---------------------------------------------------------------------------
-- Businesses and membership
-- ---------------------------------------------------------------------------
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name text not null,
  vertical text not null check (vertical in ('waste_collection','commercial_waste','plumbing_heating','electrical','scrap_vehicle','vehicle_recovery','window_gutter_cleaning','locksmith','other')),
  active boolean not null default false,
  profile jsonb not null default '{}'::jsonb,
  identity_markers text[] not null default '{}',
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

create table public.business_profile_versions (
  business_id uuid not null references public.businesses(id) on delete cascade,
  version integer not null,
  name text not null,
  active boolean not null,
  profile jsonb not null,
  changed_by uuid,
  changed_at timestamptz not null default now(),
  primary key (business_id, version)
);

-- business_id null = all businesses (group owner).
create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  business_id uuid references public.businesses(id) on delete cascade,
  role public.member_role not null,
  created_at timestamptz not null default now()
);
create unique index business_members_unique on public.business_members (user_id, coalesce(business_id, '00000000-0000-0000-0000-000000000000'::uuid));

create or replace function public.has_role(target_business uuid, minimum public.member_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.business_members m
    where m.user_id = auth.uid()
      and (m.business_id is null or m.business_id = target_business)
      and m.role >= minimum
  );
$$;

create or replace function public.user_has_role(uid uuid, target_business uuid, minimum public.member_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.business_members m
    where m.user_id = uid and (m.business_id is null or m.business_id = target_business) and m.role >= minimum
  );
$$;

create or replace function public.is_group_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.business_members m where m.user_id = auth.uid() and m.business_id is null and m.role = 'owner');
$$;

-- ---------------------------------------------------------------------------
-- Knowledge base and pricing (versioned)
-- ---------------------------------------------------------------------------
create table public.knowledge_entries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  kind text not null check (kind in ('faq','policy','service','template','note')),
  title text not null,
  body text not null,
  approved boolean not null default false,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.knowledge_versions (
  entry_id uuid not null references public.knowledge_entries(id) on delete cascade,
  version integer not null,
  title text not null,
  body text not null,
  approved boolean not null,
  changed_by uuid,
  changed_at timestamptz not null default now(),
  primary key (entry_id, version)
);

create table public.pricing_rules (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  service_key text not null,
  label text not null,
  kind text not null check (kind in ('fixed','starting_from','load_band','per_unit','hourly','item_surcharge','surcharge','callout','requires_photos','requires_site_visit','requires_assessment','manual')),
  vat_treatment text not null check (vat_treatment in ('inclusive','exclusive','outside_scope')),
  amount_pence integer check (amount_pence >= 0),
  bands jsonb,
  unit_name text,
  min_units numeric,
  hourly_rate_pence integer check (hourly_rate_pence >= 0),
  min_hours numeric,
  key text,
  minimum_charge_pence integer check (minimum_charge_pence >= 0),
  internal_note text,
  active boolean not null default true,
  approved boolean not null default false,
  approved_by uuid,
  approved_at timestamptz,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint approved_rule_has_approver check (not approved or (approved_by is not null and approved_at is not null))
);

create table public.pricing_rule_versions (
  rule_id uuid not null references public.pricing_rules(id) on delete cascade,
  version integer not null,
  snapshot jsonb not null,
  changed_by uuid,
  changed_at timestamptz not null default now(),
  primary key (rule_id, version)
);

create or replace function public.version_config_row() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    new.version := old.version + 1;
    new.updated_at := now();
  end if;
  if tg_table_name = 'businesses' then
    insert into public.business_profile_versions (business_id, version, name, active, profile, changed_by)
      values (new.id, new.version, new.name, new.active, new.profile, coalesce(auth.uid(), new.updated_by));
  elsif tg_table_name = 'knowledge_entries' then
    insert into public.knowledge_versions (entry_id, version, title, body, approved, changed_by)
      values (new.id, new.version, new.title, new.body, new.approved, coalesce(auth.uid(), new.updated_by));
  elsif tg_table_name = 'pricing_rules' then
    insert into public.pricing_rule_versions (rule_id, version, snapshot, changed_by)
      values (new.id, new.version, to_jsonb(new), coalesce(auth.uid(), new.updated_by));
  end if;
  return new;
end $$;

create trigger businesses_version after insert on public.businesses for each row execute function public.version_config_row();
create trigger businesses_version_upd before update on public.businesses for each row execute function public.version_config_row();
create trigger knowledge_version after insert on public.knowledge_entries for each row execute function public.version_config_row();
create trigger knowledge_version_upd before update on public.knowledge_entries for each row execute function public.version_config_row();
create trigger pricing_version after insert on public.pricing_rules for each row execute function public.version_config_row();
create trigger pricing_version_upd before update on public.pricing_rules for each row execute function public.version_config_row();

-- ---------------------------------------------------------------------------
-- Connected email accounts. Tokens live in Supabase Vault; only the secret id is stored here,
-- in a table no client role can read.
-- ---------------------------------------------------------------------------
create table public.email_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  provider text not null check (provider in ('gmail','microsoft')),
  address text not null unique check (address = lower(address)),
  display_name text not null,
  authorised boolean not null default false,
  authorised_by uuid references auth.users(id),
  send_enabled boolean not null default false,
  status text not null default 'disconnected' check (status in ('connected','token_expired','disconnected','error')),
  connected_at timestamptz,
  last_sync_at timestamptz,
  watch_expires_at timestamptz,
  watch_id text,
  cursor text,
  last_error text,
  created_at timestamptz not null default now()
);

create table public.email_account_secrets (
  account_id uuid not null references public.email_accounts(id) on delete cascade,
  purpose text not null check (purpose in ('read','send')),
  vault_secret_id uuid not null,
  scopes text[] not null,
  expires_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (account_id, purpose)
);

-- ---------------------------------------------------------------------------
-- Inbound email and attachments
-- ---------------------------------------------------------------------------
create table public.email_messages (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.email_accounts(id) on delete restrict,
  business_id uuid not null references public.businesses(id) on delete restrict,
  provider_message_id text not null,
  provider_thread_id text not null,
  rfc_message_id text,
  "references" text[] not null default '{}',
  from_address text not null,
  from_name text,
  to_addresses text[] not null default '{}',
  cc_addresses text[] not null default '{}',
  reply_to text,
  subject text not null default '',
  body_text text not null default '',
  headers jsonb not null default '{}'::jsonb,
  received_at timestamptz not null,
  state public.email_state not null default 'received',
  priority public.priority not null default 'normal',
  categories text[] not null default '{}',
  risk_flags text[] not null default '{}',
  summary text,
  customer_type text,
  snoozed_until timestamptz,
  assigned_to uuid references auth.users(id),
  state_changed_at timestamptz not null default now(),
  state_changed_by text not null default 'system',
  created_at timestamptz not null default now(),
  unique (account_id, provider_message_id)
);
create index email_messages_business_state on public.email_messages (business_id, state, received_at desc);
create index email_messages_thread on public.email_messages (account_id, provider_thread_id, received_at);
create index email_messages_sender on public.email_messages (lower(from_address), received_at desc);

-- The business on an email must be the business that owns the receiving account.
create or replace function public.email_business_matches_account() returns trigger language plpgsql as $$
begin
  if new.business_id <> (select business_id from public.email_accounts where id = new.account_id) then
    raise exception 'email business does not match receiving account business';
  end if;
  return new;
end $$;
create trigger email_business_check before insert or update of business_id, account_id on public.email_messages
  for each row execute function public.email_business_matches_account();

create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  email_id uuid not null references public.email_messages(id) on delete cascade,
  filename text not null,
  mime_type text not null,
  size integer not null,
  sha256 text,
  provider_attachment_id text,
  storage_path text,
  scan_status text not null default 'pending' check (scan_status in ('pending','clean','blocked')),
  scan_reason text
);

-- ---------------------------------------------------------------------------
-- Quotations, drafts, immutable versions, approvals, sends
-- ---------------------------------------------------------------------------
create table public.quotations (
  id uuid primary key default gen_random_uuid(),
  email_id uuid not null references public.email_messages(id) on delete cascade,
  business_id uuid not null references public.businesses(id),
  service_key text,
  status text not null,
  lines jsonb not null default '[]'::jsonb,
  net_pence integer not null default 0,
  vat_pence integer not null default 0,
  total_pence integer,
  vat_note text,
  assumptions text[] not null default '{}',
  missing text[] not null default '{}',
  unpriced_items text[] not null default '{}',
  rules_used jsonb not null default '[]'::jsonb,
  confidence text not null,
  created_by text not null default 'system',
  created_at timestamptz not null default now()
);

create table public.drafts (
  id uuid primary key default gen_random_uuid(),
  email_id uuid not null references public.email_messages(id) on delete cascade,
  business_id uuid not null references public.businesses(id),
  current_version_id uuid,
  review_category public.review_category not null,
  review_checklist jsonb not null default '[]'::jsonb,
  uncertainties text[] not null default '{}',
  missing_information text[] not null default '{}',
  suggested_next_steps text[] not null default '{}',
  quotation_id uuid references public.quotations(id),
  created_at timestamptz not null default now()
);
create unique index drafts_one_per_email on public.drafts (email_id);

create table public.draft_versions (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.drafts(id) on delete cascade,
  version integer not null,
  author text not null, -- 'ai' or a user id
  final jsonb not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  blocks text[] not null default '{}',
  warnings text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (draft_id, version)
);
alter table public.drafts add constraint drafts_current_version_fk foreign key (current_version_id) references public.draft_versions(id) deferrable initially deferred;

-- The sending account on a version must belong to the draft's business and be the receiving account.
create or replace function public.draft_version_guard() returns trigger language plpgsql as $$
declare d record; acct record;
begin
  if tg_op <> 'INSERT' then
    raise exception 'draft versions are immutable; create a new version instead';
  end if;
  select dr.business_id, em.account_id into d from public.drafts dr join public.email_messages em on em.id = dr.email_id where dr.id = new.draft_id;
  select id, business_id, address into acct from public.email_accounts where id = (new.final->>'accountId')::uuid;
  if acct.id is null or acct.business_id <> d.business_id or acct.id <> d.account_id then
    raise exception 'draft version sending account must be the business''s receiving account';
  end if;
  if lower(new.final->>'from') <> acct.address then
    raise exception 'draft version from-address does not match the sending account';
  end if;
  return new;
end $$;
create trigger draft_versions_guard before insert or update or delete on public.draft_versions
  for each row execute function public.draft_version_guard();

create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  draft_version_id uuid not null references public.draft_versions(id),
  content_hash text not null,
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  thread_fingerprint text not null
);
create unique index approvals_one_active_per_version on public.approvals (draft_version_id) where revoked_at is null;

create or replace function public.approval_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare v record;
begin
  if tg_op = 'UPDATE' then
    -- Only revocation is permitted.
    if new.draft_version_id <> old.draft_version_id or new.content_hash <> old.content_hash or new.approved_by <> old.approved_by
       or new.approved_at <> old.approved_at or new.expires_at <> old.expires_at or new.thread_fingerprint <> old.thread_fingerprint
       or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then
      raise exception 'approvals cannot be altered, only revoked';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then raise exception 'approvals cannot be deleted'; end if;

  select dv.id, dv.content_hash, dv.blocks, d.current_version_id, d.business_id
    into v from public.draft_versions dv join public.drafts d on d.id = dv.draft_id where dv.id = new.draft_version_id;
  if v.id is null then raise exception 'draft version not found'; end if;
  if v.current_version_id <> v.id then raise exception 'only the current draft version can be approved'; end if;
  if new.content_hash <> v.content_hash then raise exception 'approval hash does not match draft version'; end if;
  if coalesce(array_length(v.blocks, 1), 0) > 0 then raise exception 'draft version has unresolved blocks'; end if;
  if not public.user_has_role(new.approved_by, v.business_id, 'approver') then raise exception 'approver lacks permission for this business'; end if;
  if new.expires_at <= now() then raise exception 'approval already expired'; end if;
  return new;
end $$;
create trigger approvals_guard before insert or update or delete on public.approvals for each row execute function public.approval_guard();

create table public.send_records (
  id uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.approvals(id),
  draft_version_id uuid not null unique references public.draft_versions(id),
  idempotency_key text not null unique,
  rfc_message_id text not null unique,
  status public.send_status not null default 'claimed',
  provider_message_id text,
  provider_response text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.send_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare a record; mode text;
begin
  if tg_op = 'DELETE' then raise exception 'send records cannot be deleted'; end if;
  if tg_op = 'UPDATE' then
    if old.status = 'confirmed' and new.status <> 'confirmed' then raise exception 'a confirmed send cannot be changed'; end if;
    if new.draft_version_id <> old.draft_version_id or new.approval_id <> old.approval_id or new.rfc_message_id <> old.rfc_message_id then
      raise exception 'send record identity cannot change';
    end if;
    select sending_mode into mode from public.app_settings where id = 1;
    if new.status = 'confirmed' and new.provider_message_id is null then raise exception 'confirmed sends need a provider message id'; end if;
    new.updated_at := now();
    return new;
  end if;
  select ap.*, dv.content_hash as version_hash, d.current_version_id
    into a from public.approvals ap join public.draft_versions dv on dv.id = ap.draft_version_id join public.drafts d on d.id = dv.draft_id
    where ap.id = new.approval_id;
  if a.id is null then raise exception 'no approval for send'; end if;
  if a.draft_version_id <> new.draft_version_id then raise exception 'approval is for a different draft version'; end if;
  if a.revoked_at is not null then raise exception 'approval revoked'; end if;
  if a.expires_at <= now() then raise exception 'approval expired'; end if;
  if a.content_hash <> a.version_hash then raise exception 'approved content does not match draft version'; end if;
  if a.current_version_id <> new.draft_version_id then raise exception 'not the current draft version'; end if;
  return new;
end $$;
create trigger send_records_guard before insert or update or delete on public.send_records for each row execute function public.send_guard();

create table public.outbound_messages (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.email_accounts(id),
  provider_thread_id text not null,
  provider_message_id text,
  draft_version_id uuid references public.draft_versions(id),
  body_text text not null,
  simulated boolean not null,
  sent_at timestamptz not null default now()
);
create index outbound_thread on public.outbound_messages (account_id, provider_thread_id, sent_at);

-- ---------------------------------------------------------------------------
-- State machine (mirrors src/core/state-machine.ts — a test checks they are identical)
-- ---------------------------------------------------------------------------
create table public.email_state_transitions (
  from_state public.email_state not null,
  to_state public.email_state not null,
  primary key (from_state, to_state)
);
insert into public.email_state_transitions (from_state, to_state) values
  ('received','queued_for_analysis'),('received','no_reply_required'),('received','closed'),
  ('queued_for_analysis','analysing'),('queued_for_analysis','no_reply_required'),('queued_for_analysis','closed'),
  ('analysing','classified'),('analysing','queued_for_analysis'),('analysing','owner_input_required'),('analysing','no_reply_required'),
  ('classified','draft_generated'),('classified','owner_input_required'),('classified','no_reply_required'),
  ('draft_generated','awaiting_approval'),('draft_generated','owner_input_required'),
  ('awaiting_approval','editing'),('awaiting_approval','approved'),('awaiting_approval','rejected'),('awaiting_approval','snoozed'),('awaiting_approval','no_reply_required'),('awaiting_approval','owner_input_required'),('awaiting_approval','queued_for_analysis'),('awaiting_approval','closed'),
  ('owner_input_required','editing'),('owner_input_required','approved'),('owner_input_required','rejected'),('owner_input_required','snoozed'),('owner_input_required','no_reply_required'),('owner_input_required','queued_for_analysis'),('owner_input_required','closed'),
  ('editing','awaiting_approval'),('editing','owner_input_required'),('editing','approved'),('editing','rejected'),
  ('approved','queued_for_sending'),('approved','editing'),('approved','awaiting_approval'),
  ('queued_for_sending','sending'),('queued_for_sending','awaiting_approval'),('queued_for_sending','sending_failed'),
  ('sending','sent'),('sending','sent_sandbox'),('sending','sending_failed'),
  ('sent','closed'),('sent','queued_for_analysis'),
  ('sent_sandbox','closed'),('sent_sandbox','queued_for_analysis'),
  ('sending_failed','queued_for_sending'),('sending_failed','awaiting_approval'),('sending_failed','closed'),
  ('rejected','queued_for_analysis'),('rejected','editing'),('rejected','closed'),('rejected','no_reply_required'),
  ('snoozed','awaiting_approval'),('snoozed','owner_input_required'),('snoozed','closed'),
  ('no_reply_required','queued_for_analysis'),('no_reply_required','awaiting_approval'),('no_reply_required','closed'),
  ('closed','queued_for_analysis');

create or replace function public.enforce_email_state_transition() returns trigger language plpgsql security definer set search_path = public as $$
declare cur uuid;
begin
  if new.state = old.state then return new; end if;
  if not exists (select 1 from public.email_state_transitions where from_state = old.state and to_state = new.state) then
    raise exception 'illegal email state transition % -> %', old.state, new.state;
  end if;
  if new.state in ('approved','queued_for_sending') then
    select current_version_id into cur from public.drafts where email_id = new.id;
    if not exists (select 1 from public.approvals where draft_version_id = cur and revoked_at is null and expires_at > now()) then
      raise exception 'cannot enter % without an active approval of the current draft version', new.state;
    end if;
  end if;
  if new.state = 'sent' then
    select current_version_id into cur from public.drafts where email_id = new.id;
    if not exists (select 1 from public.send_records where draft_version_id = cur and status = 'confirmed') then
      raise exception 'cannot mark sent without a provider-confirmed send record';
    end if;
  end if;
  if new.state = 'sent_sandbox' then
    select current_version_id into cur from public.drafts where email_id = new.id;
    if not exists (select 1 from public.send_records where draft_version_id = cur and status = 'simulated') then
      raise exception 'cannot mark sandbox-sent without a simulated send record';
    end if;
  end if;
  new.state_changed_at := now();
  insert into public.audit_log (actor, business_id, entity, entity_id, action, detail)
    values (coalesce(new.state_changed_by, 'system'), new.business_id, 'email', new.id::text, 'state:' || old.state || '->' || new.state, null);
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- CRM (lightweight), follow-ups, notifications, feedback, usage, audit
-- ---------------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  email text not null check (email = lower(email)),
  name text,
  phone text,
  postcode text,
  customer_type text,
  notes text,
  stage text not null default 'new_enquiry' check (stage in ('new_enquiry','awaiting_information','quotation_prepared','quotation_approved','quotation_sent','awaiting_customer_response','booking_proposed','booking_confirmed','job_completed','invoice_issued','payment_received','closed','unsuccessful')),
  -- Booking and payment stages may only be set from verified sources.
  stage_source text not null default 'system' check (stage_source in ('system','owner','accounting_integration','calendar_integration')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, email)
);

create table public.follow_up_loops (
  thread_key text primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  trigger text not null,
  sent_at timestamptz not null,
  follow_ups_sent integer not null default 0,
  last_follow_up_at timestamptz,
  known_inbound_ids text[] not null default '{}',
  customer_replied_after boolean not null default false,
  closed boolean not null default false,
  booking_confirmed boolean not null default false,
  invoice_paid boolean not null default false,
  customer_declined boolean not null default false,
  do_not_contact boolean not null default false
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  business_id uuid references public.businesses(id) on delete cascade,
  email_id uuid references public.email_messages(id) on delete cascade,
  level text not null check (level in ('immediate','digest')),
  title text not null,
  safe_text text not null,
  channel text not null,
  delivered_at timestamptz,
  error text,
  read_at timestamptz
);

create table public.feedback_records (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.drafts(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  items jsonb not null,
  status text not null default 'suggested' check (status in ('suggested','accepted','dismissed')),
  decided_by uuid,
  at timestamptz not null default now()
);

create table public.ai_usage (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  email_id uuid references public.email_messages(id) on delete set null,
  business_id uuid references public.businesses(id) on delete set null,
  purpose text not null,
  model text not null,
  input_tokens integer not null,
  output_tokens integer not null,
  cache_read_tokens integer not null default 0,
  cache_write_tokens integer not null default 0,
  cost_usd_micros bigint not null
);
create index ai_usage_at on public.ai_usage (at);

create table public.integration_health (
  account_id uuid primary key references public.email_accounts(id) on delete cascade,
  last_push_at timestamptz,
  last_poll_at timestamptz,
  last_success_at timestamptz,
  consecutive_failures integer not null default 0,
  last_error text,
  updated_at timestamptz not null default now()
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null,
  business_id uuid,
  entity text not null,
  entity_id text not null,
  action text not null,
  detail jsonb
);
create index audit_log_entity on public.audit_log (entity, entity_id, at);

create or replace function public.audit_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit log is append-only';
end $$;
create trigger audit_log_immutable before update or delete on public.audit_log for each row execute function public.audit_append_only();

create trigger email_state_machine before update of state on public.email_messages
  for each row execute function public.enforce_email_state_transition();

-- Config change auditing
create or replace function public.audit_config_change() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_log (actor, business_id, entity, entity_id, action, detail)
  values (coalesce(auth.uid()::text, 'system'),
          case when tg_table_name = 'app_settings' then null else coalesce((to_jsonb(new)->>'business_id')::uuid, (to_jsonb(new)->>'id')::uuid) end,
          tg_table_name, coalesce(to_jsonb(new)->>'id', '1'), lower(tg_op),
          jsonb_build_object('before', case when tg_op = 'UPDATE' then to_jsonb(old) end, 'after', to_jsonb(new)));
  return new;
end $$;
create trigger audit_settings after update on public.app_settings for each row execute function public.audit_config_change();
create trigger audit_businesses after insert or update on public.businesses for each row execute function public.audit_config_change();
create trigger audit_pricing after insert or update on public.pricing_rules for each row execute function public.audit_config_change();
create trigger audit_knowledge after insert or update on public.knowledge_entries for each row execute function public.audit_config_change();
create trigger audit_accounts after insert or update of authorised, send_enabled, status, business_id on public.email_accounts for each row execute function public.audit_config_change();
create trigger audit_members after insert or update or delete on public.business_members for each row execute function public.audit_config_change();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table public.app_settings enable row level security;
alter table public.businesses enable row level security;
alter table public.business_profile_versions enable row level security;
alter table public.business_members enable row level security;
alter table public.knowledge_entries enable row level security;
alter table public.knowledge_versions enable row level security;
alter table public.pricing_rules enable row level security;
alter table public.pricing_rule_versions enable row level security;
alter table public.email_accounts enable row level security;
alter table public.email_account_secrets enable row level security;
alter table public.email_messages enable row level security;
alter table public.attachments enable row level security;
alter table public.quotations enable row level security;
alter table public.drafts enable row level security;
alter table public.draft_versions enable row level security;
alter table public.approvals enable row level security;
alter table public.send_records enable row level security;
alter table public.outbound_messages enable row level security;
alter table public.email_state_transitions enable row level security;
alter table public.customers enable row level security;
alter table public.follow_up_loops enable row level security;
alter table public.notifications enable row level security;
alter table public.feedback_records enable row level security;
alter table public.ai_usage enable row level security;
alter table public.integration_health enable row level security;
alter table public.audit_log enable row level security;

-- Settings: any member can read; only the group owner can change. Live mode needs the
-- authorising owner recorded (check constraint) — set via the authorise_live_sending() RPC.
create policy settings_read on public.app_settings for select to authenticated using (exists (select 1 from public.business_members where user_id = auth.uid()));
create policy settings_write on public.app_settings for update to authenticated using (public.is_group_owner()) with check (public.is_group_owner());

create policy businesses_read on public.businesses for select to authenticated using (public.has_role(id, 'viewer'));
create policy businesses_write on public.businesses for update to authenticated using (public.has_role(id, 'owner')) with check (public.has_role(id, 'owner'));
create policy businesses_insert on public.businesses for insert to authenticated with check (public.is_group_owner());
create policy business_versions_read on public.business_profile_versions for select to authenticated using (public.has_role(business_id, 'viewer'));

create policy members_read_self on public.business_members for select to authenticated using (user_id = auth.uid() or public.is_group_owner());
create policy members_manage on public.business_members for all to authenticated using (public.is_group_owner()) with check (public.is_group_owner());

create policy knowledge_read on public.knowledge_entries for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy knowledge_write on public.knowledge_entries for all to authenticated using (public.has_role(business_id, 'owner')) with check (public.has_role(business_id, 'owner'));
create policy knowledge_versions_read on public.knowledge_versions for select to authenticated using (exists (select 1 from public.knowledge_entries k where k.id = entry_id and public.has_role(k.business_id, 'viewer')));

create policy pricing_read on public.pricing_rules for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy pricing_write on public.pricing_rules for all to authenticated using (public.has_role(business_id, 'owner')) with check (public.has_role(business_id, 'owner'));
create policy pricing_versions_read on public.pricing_rule_versions for select to authenticated using (exists (select 1 from public.pricing_rules r where r.id = rule_id and public.has_role(r.business_id, 'viewer')));

create policy accounts_read on public.email_accounts for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy accounts_owner_update on public.email_accounts for update to authenticated using (public.has_role(business_id, 'owner')) with check (public.has_role(business_id, 'owner'));
-- email_account_secrets: no policies → no client access at all.

create policy emails_read on public.email_messages for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy attachments_read on public.attachments for select to authenticated using (exists (select 1 from public.email_messages e where e.id = email_id and public.has_role(e.business_id, 'viewer')));
create policy quotations_read on public.quotations for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy drafts_read on public.drafts for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy versions_read on public.draft_versions for select to authenticated using (exists (select 1 from public.drafts d where d.id = draft_id and public.has_role(d.business_id, 'viewer')));
create policy approvals_read on public.approvals for select to authenticated using (exists (select 1 from public.draft_versions v join public.drafts d on d.id = v.draft_id where v.id = draft_version_id and public.has_role(d.business_id, 'viewer')));
create policy sends_read on public.send_records for select to authenticated using (exists (select 1 from public.draft_versions v join public.drafts d on d.id = v.draft_id where v.id = draft_version_id and public.has_role(d.business_id, 'viewer')));
create policy outbound_read on public.outbound_messages for select to authenticated using (exists (select 1 from public.email_accounts a where a.id = account_id and public.has_role(a.business_id, 'viewer')));
create policy transitions_read on public.email_state_transitions for select to authenticated using (true);
create policy customers_read on public.customers for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy customers_owner_write on public.customers for update to authenticated using (public.has_role(business_id, 'approver')) with check (public.has_role(business_id, 'approver'));
create policy loops_read on public.follow_up_loops for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy notifications_read on public.notifications for select to authenticated using (business_id is null and public.is_group_owner() or public.has_role(business_id, 'viewer'));
create policy feedback_read on public.feedback_records for select to authenticated using (public.has_role(business_id, 'viewer'));
create policy feedback_decide on public.feedback_records for update to authenticated using (public.has_role(business_id, 'owner')) with check (public.has_role(business_id, 'owner'));
create policy usage_read on public.ai_usage for select to authenticated using (public.is_group_owner());
create policy health_read on public.integration_health for select to authenticated using (exists (select 1 from public.email_accounts a where a.id = account_id and public.has_role(a.business_id, 'viewer')));
create policy audit_read on public.audit_log for select to authenticated using (public.is_group_owner() or (business_id is not null and public.has_role(business_id, 'owner')));

-- Owner action: authorise live sending (records who and when).
create or replace function public.authorise_live_sending(confirm text) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_group_owner() then raise exception 'only the group owner can authorise live sending'; end if;
  if confirm <> 'I authorise live email sending' then raise exception 'confirmation phrase required'; end if;
  update public.app_settings set sending_mode = 'live', live_sending_authorised_by = auth.uid(), live_sending_authorised_at = now(), updated_at = now() where id = 1;
end $$;
revoke all on function public.authorise_live_sending(text) from public, anon;
grant execute on function public.authorise_live_sending(text) to authenticated;

-- Least privilege for client roles.
revoke all on all tables in schema public from anon;
revoke insert, update, delete on public.email_messages, public.attachments, public.quotations, public.drafts, public.draft_versions,
  public.approvals, public.send_records, public.outbound_messages, public.audit_log, public.ai_usage, public.email_account_secrets,
  public.notifications, public.follow_up_loops, public.integration_health from authenticated;
