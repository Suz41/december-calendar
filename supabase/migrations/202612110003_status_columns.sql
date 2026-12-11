alter table public.calendar_events
    add column if not exists status text not null default 'active';

alter table public.calendar_tasks
    add column if not exists status text not null default 'pending';

update public.calendar_tasks
set status = case when completed then 'completed' else 'pending' end
where status not in ('pending', 'completed', 'cancelled');
