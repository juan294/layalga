-- Dispatch records a handoff, independently of queue age and worker ownership.
alter table public.runs add column last_dispatched_at timestamptz;
