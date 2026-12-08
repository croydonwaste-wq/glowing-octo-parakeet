-- IMAP/SMTP mailboxes (e.g. cPanel hosting such as A2 Hosting). The mailbox password is stored in
-- Vault through store_account_secret, exactly like OAuth refresh tokens: "read" when the owner
-- connects the inbox, "send" only when the owner separately grants send permission.

alter table public.email_accounts drop constraint if exists email_accounts_provider_check;
alter table public.email_accounts add constraint email_accounts_provider_check check (provider in ('gmail','microsoft','imap'));

-- Server names and ports only. Never a password.
alter table public.email_accounts add column server jsonb;
alter table public.email_accounts add constraint email_accounts_imap_server check (
  provider <> 'imap' or (
    server is not null and server ? 'imapHost' and server ? 'imapPort' and server ? 'smtpHost' and server ? 'smtpPort' and server ? 'username'
    and not (server ? 'password')
  )
);

-- Croydon Waste's customer inbox (confirmed by the owner, 8 Dec 2026). Hosted on A2 Hosting; DNS MX
-- points at mail.croydonwaste.co.uk. It starts DISCONNECTED and unauthorised: nothing is read until
-- the owner enters the mailbox password in Settings → Connected inboxes.
insert into public.email_accounts (business_id, provider, address, display_name, server)
select id, 'imap', 'info@croydonwaste.co.uk', 'Croydon Waste',
  '{"imapHost":"mail.croydonwaste.co.uk","imapPort":993,"smtpHost":"mail.croydonwaste.co.uk","smtpPort":465,"username":"info@croydonwaste.co.uk"}'::jsonb
from public.businesses where slug = 'croydon-waste'
on conflict (address) do nothing;

-- Owners may update their inbox rows from the dashboard, but server details can only be changed
-- through the API, which requires the password to be entered again. Otherwise a changed host name
-- would receive the stored password on the next connection.
create or replace function public.guard_account_server() returns trigger language plpgsql as $$
begin
  if current_user = 'authenticated' and (new.server is distinct from old.server or new.provider is distinct from old.provider or new.address is distinct from old.address) then
    raise exception 'Inbox server, provider and address can only be changed by reconnecting the inbox';
  end if;
  return new;
end $$;
create trigger email_accounts_server_guard before update on public.email_accounts for each row execute function public.guard_account_server();
