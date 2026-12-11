alter table public.calendar_events
    add column if not exists color text not null default 'blue';
