-- Driver app: drivers see only runs assigned to them (yesterday .. next 14 days, Calgary time),
-- only while their account is active. They can start/finish their own runs and mark their own stops.
create or replace function private.me_active() returns boolean
language sql stable security definer set search_path = '' as
$$ select coalesce((select active from public.profiles where id = auth.uid()), false) $$;

create or replace function private.my_assignment_ids() returns setof bigint
language sql stable security definer set search_path = '' as $$
  select a.id from public.run_assignments a
   where a.driver_id = auth.uid() and private.me_active()
     and a.service_date between (now() at time zone 'America/Edmonton')::date - 1
                            and (now() at time zone 'America/Edmonton')::date + 14 $$;

create or replace function private.my_run_ids() returns setof bigint
language sql stable security definer set search_path = '' as
$$ select a.run_id from public.run_assignments a where a.id in (select private.my_assignment_ids()) $$;

create or replace function private.my_call_ids() returns setof bigint
language sql stable security definer set search_path = '' as
$$ select s.call_id from public.run_stops s where s.run_id in (select private.my_run_ids()) $$;

create or replace function private.my_site_ids() returns setof bigint
language sql stable security definer set search_path = '' as
$$ select c.site_id from public.calls c where c.id in (select private.my_call_ids()) and c.site_id is not null $$;

revoke execute on function private.me_active(), private.my_assignment_ids(), private.my_run_ids(), private.my_call_ids(), private.my_site_ids() from public, anon;
grant execute on function private.me_active(), private.my_assignment_ids(), private.my_run_ids(), private.my_call_ids(), private.my_site_ids() to authenticated;

drop policy if exists driver_own on public.run_assignments;
drop policy if exists driver_runs on public.runs;
drop policy if exists driver_stops on public.run_stops;
drop policy if exists driver_calls on public.calls;
drop policy if exists driver_sites on public.sites;
drop policy if exists driver_events on public.stop_events;

create policy driver_own on public.run_assignments for select to authenticated using (id in (select private.my_assignment_ids()));
create policy driver_runs on public.runs for select to authenticated using (id in (select private.my_run_ids()));
create policy driver_stops on public.run_stops for select to authenticated using (run_id in (select private.my_run_ids()));
create policy driver_calls on public.calls for select to authenticated using (id in (select private.my_call_ids()));
create policy driver_sites on public.sites for select to authenticated using (id in (select private.my_site_ids()));
create policy driver_events_read on public.stop_events for select to authenticated using (assignment_id in (select private.my_assignment_ids()));
create policy driver_events on public.stop_events for insert to authenticated with check (
  assignment_id in (select private.my_assignment_ids())
  and call_id in (select s.call_id from public.run_stops s join public.run_assignments a on a.run_id = s.run_id where a.id = assignment_id));

-- start / finish a run (drivers can't update assignments directly)
create or replace function public.driver_run_state(p_assignment bigint, p_action text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_assignment not in (select private.my_assignment_ids()) then raise exception 'Not your run'; end if;
  if p_action = 'start' then update public.run_assignments set started_at = coalesce(started_at, now()) where id = p_assignment;
  elsif p_action = 'finish' then update public.run_assignments set finished_at = now() where id = p_assignment and started_at is not null;
  else raise exception 'Unknown action'; end if;
end $$;
revoke execute on function public.driver_run_state(bigint, text) from public, anon;
grant execute on function public.driver_run_state(bigint, text) to authenticated;

create index if not exists stop_events_assignment on public.stop_events(assignment_id, created_at);
create index if not exists run_assignments_driver_date on public.run_assignments(driver_id, service_date);
