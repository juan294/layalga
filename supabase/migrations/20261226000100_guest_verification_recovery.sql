-- Old contacts cannot recover an already spent verification.
alter table public.guest_contacts
  add column verification_attempt_hash text,
  add column verified_return_expires_at timestamptz;
