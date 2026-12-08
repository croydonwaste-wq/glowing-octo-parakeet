-- WhatsApp system-user access tokens, encrypted in Supabase Vault. Only the service role can call
-- these; no client role can read a token. (Skipped by the embedded test database, which has no Vault.)
create or replace function public.store_wa_token(p_number uuid, p_token text)
returns void language plpgsql security definer set search_path = public, vault as $$
declare existing uuid;
begin
  select vault_secret_id into existing from public.wa_number_secrets where number_id = p_number;
  if existing is null then
    insert into public.wa_number_secrets (number_id, vault_secret_id) values (p_number, vault.create_secret(p_token, 'mailroom:wa:' || p_number));
  else
    perform vault.update_secret(existing, p_token);
    update public.wa_number_secrets set updated_at = now() where number_id = p_number;
  end if;
end $$;

create or replace function public.get_wa_token(p_number uuid)
returns text language sql security definer set search_path = public, vault as $$
  select ds.decrypted_secret from public.wa_number_secrets s join vault.decrypted_secrets ds on ds.id = s.vault_secret_id where s.number_id = p_number;
$$;

-- Disconnecting deletes the token and stops reading and sending. It does not touch the number on Meta's side.
create or replace function public.delete_wa_token(p_number uuid)
returns void language plpgsql security definer set search_path = public, vault as $$
begin
  delete from vault.secrets where id in (select vault_secret_id from public.wa_number_secrets where number_id = p_number);
  delete from public.wa_number_secrets where number_id = p_number;
  update public.wa_numbers set status = 'disconnected', send_enabled = false, authorised = false where id = p_number;
end $$;

revoke all on function public.store_wa_token(uuid, text) from public, anon, authenticated;
revoke all on function public.get_wa_token(uuid) from public, anon, authenticated;
revoke all on function public.delete_wa_token(uuid) from public, anon, authenticated;
grant execute on function public.store_wa_token(uuid, text) to service_role;
grant execute on function public.get_wa_token(uuid) to service_role;
grant execute on function public.delete_wa_token(uuid) to service_role;
