create table if not exists public.calendar_events (
    id text primary key,
    date_id text not null,
    date text not null,
    title text not null,
    time text not null default '',
    notes text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz
);

create index if not exists calendar_events_date_id_idx on public.calendar_events (date_id);

create table if not exists public.calendar_tasks (
    id text primary key,
    title text not null,
    date_id text not null default '',
    due_date text not null default '',
    priority text not null default 'medium',
    notes text not null default '',
    completed boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz
);

create index if not exists calendar_tasks_completed_idx on public.calendar_tasks (completed);

alter table public.calendar_events enable row level security;
alter table public.calendar_tasks enable row level security;
