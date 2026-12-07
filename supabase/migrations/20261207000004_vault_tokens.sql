-- OAuth refresh tokens are stored encrypted in Supabase Vault. Only the service role (Edge Functions)
-- can call these functions; no client role can read tokens.
-- (Skipped by the embedded-Postgres test-suite, which has no Vault extension.)

create or replace function public.store_account_secret(p_account uuid, p_purpose text, p_secret text, p_scopes text[], p_expires timestamptz)
returns void language plpgsql security definer set search_path = public, vault as $$
declare existing uuid;
begin
  select vault_secret_id into existing from public.email_account_secrets where account_id = p_account and purpose = p_purpose;
  if existing is null then
    insert into public.email_account_secrets (account_id, purpose, vault_secret_id, scopes, expires_at)
    values (p_account, p_purpose, vault.create_secret(p_secret, 'mailroom:' || p_account || ':' || p_purpose), p_scopes, p_expires);
  else
    perform vault.update_secret(existing, p_secret);
    update public.email_account_secrets set scopes = p_scopes, expires_at = p_expires, updated_at = now() where account_id = p_account and purpose = p_purpose;
  end if;
end $$;

create or replace function public.get_account_secret(p_account uuid, p_purpose text)
returns text language sql security definer set search_path = public, vault as $$
  select ds.decrypted_secret from public.email_account_secrets s join vault.decrypted_secrets ds on ds.id = s.vault_secret_id
  where s.account_id = p_account and s.purpose = p_purpose;
$$;

-- Disconnecting an account deletes its tokens.
create or replace function public.delete_account_secrets(p_account uuid)
returns void language plpgsql security definer set search_path = public, vault as $$
begin
  delete from vault.secrets where id in (select vault_secret_id from public.email_account_secrets where account_id = p_account);
  delete from public.email_account_secrets where account_id = p_account;
  update public.email_accounts set status = 'disconnected', send_enabled = false, cursor = null, watch_expires_at = null where id = p_account;
end $$;

revoke all on function public.store_account_secret(uuid, text, text, text[], timestamptz) from public, anon, authenticated;
revoke all on function public.get_account_secret(uuid, text) from public, anon, authenticated;
revoke all on function public.delete_account_secrets(uuid) from public, anon, authenticated;
