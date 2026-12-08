-- Explicit table privileges. Newer Supabase projects no longer grant the API roles access to new
-- tables by default, so nothing here may rely on default privileges. Row-level security still
-- decides which rows a signed-in user can see or change.

-- Edge Functions (service role): full access.
grant usage on schema public to service_role, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role, authenticated;
grant execute on function public.create_draft_with_version(jsonb, jsonb) to service_role;
-- Vault functions (absent where the Vault extension is not installed, e.g. the embedded test database).
do $$
declare f text;
begin
  foreach f in array array['public.store_account_secret(uuid,text,text,text[],timestamptz)', 'public.get_account_secret(uuid,text)', 'public.delete_account_secrets(uuid)'] loop
    if to_regprocedure(f) is not null then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;

-- Signed-in dashboard users: read (under RLS); write only owner configuration (under RLS).
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke insert, update, delete on public.email_messages, public.attachments, public.quotations, public.drafts, public.draft_versions,
  public.approvals, public.send_records, public.outbound_messages, public.audit_log, public.ai_usage,
  public.notifications, public.follow_up_loops, public.integration_health from authenticated;
revoke all on public.email_account_secrets from authenticated;

-- Never: anonymous access, or TRUNCATE (which bypasses row-level security) for client roles.
revoke all on all tables in schema public from anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;
