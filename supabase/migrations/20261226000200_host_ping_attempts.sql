-- Leave legacy receipts intact. New work must never match the former sender's retry predicate.
alter table public.host_email_pings
  add column attempts integer not null default 0 check (attempts >= 0),
  add column next_action_at timestamptz,
  drop constraint host_email_pings_status_check,
  add constraint host_email_pings_status_check check (status in (
    'sending', 'failed', 'sent', 'reserved', 'dispatching', 'retryable', 'unknown', 'exhausted'
  ));
