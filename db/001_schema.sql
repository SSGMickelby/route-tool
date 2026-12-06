-- Super Save route app: phase 1 schema (dispatcher), with phase 2/3 tables (drivers, tracking) ready but unused.
create type public.app_role as enum ('admin','dispatcher','driver');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role public.app_role not null default 'dispatcher',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- helper: current user's role (security definer avoids RLS recursion)
create or replace function public.my_role() returns public.app_role
language sql stable security definer set search_path = public as
$$ select role from public.profiles where id = auth.uid() and active $$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as
$$ select coalesce(public.my_role() in ('admin','dispatcher'), false) $$;

-- new auth users get a profile (role defaults to dispatcher; admin promotes/demotes)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as
$$ begin insert into public.profiles(id, full_name) values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email)); return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- one row per distinct raw address; fixed pins are reused on every import
create table public.sites (
  id bigint generated always as identity primary key,
  raw_address text not null unique,
  clean_address text,
  lat double precision, lon double precision,
  confidence text check (confidence in ('Good','Approx','Check','Failed','Manual')),
  located_by text,           -- 'city parcel', 'google', 'manual', ...
  postal_code text,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table public.imports (
  id bigint generated always as identity primary key,
  label text,
  file_names text[],
  call_count int,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

-- one row per call line in a trr111 report (original route/seq kept for manual re-entry)
create table public.calls (
  id bigint generated always as identity primary key,
  import_id bigint not null references public.imports(id) on delete cascade,
  site_id bigint references public.sites(id),
  orig_route text not null, orig_seq int, orig_day text,
  customer_no text, loc_no text, name text, description text,
  raw_address text, freq text, service_days text[], notes text,
  toilet_type text, serial text, next_service text
);
create index on public.calls(import_id);

create table public.plans (
  id bigint generated always as identity primary key,
  import_id bigint references public.imports(id) on delete cascade,
  name text not null,
  settings jsonb,            -- min/max calls, minutes per call, max shift, runs per week ...
  totals jsonb,              -- drive hours, km, compared with current
  is_active boolean not null default false,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create unique index one_active_plan on public.plans((true)) where is_active;

create table public.runs (
  id bigint generated always as identity primary key,
  plan_id bigint not null references public.plans(id) on delete cascade,
  code text not null,        -- e.g. 2CSW
  day smallint not null check (day between 1 and 7),
  truck text,
  drive_sec int, dist_m int,
  unique (plan_id, code)
);

create table public.run_stops (
  run_id bigint not null references public.runs(id) on delete cascade,
  seq int not null,
  call_id bigint not null references public.calls(id) on delete cascade,
  primary key (run_id, seq)
);

-- ===== phase 2 (drivers) =====
create table public.run_assignments (
  id bigint generated always as identity primary key,
  run_id bigint not null references public.runs(id) on delete cascade,
  driver_id uuid not null references public.profiles(id),
  service_date date not null,
  started_at timestamptz, finished_at timestamptz,
  unique (run_id, service_date)
);

create table public.stop_events (
  id bigint generated always as identity primary key,
  assignment_id bigint not null references public.run_assignments(id) on delete cascade,
  call_id bigint not null references public.calls(id),
  status text not null check (status in ('arrived','serviced','skipped','issue')),
  note text, photo_path text,
  lat double precision, lon double precision,
  created_at timestamptz not null default now()
);

-- ===== phase 3 (tracking while logged into a run) =====
create table public.driver_positions (
  id bigint generated always as identity primary key,
  assignment_id bigint not null references public.run_assignments(id) on delete cascade,
  driver_id uuid not null references public.profiles(id),
  lat double precision not null, lon double precision not null,
  accuracy_m real, speed_mps real, heading real,
  recorded_at timestamptz not null default now()
);
create index on public.driver_positions(assignment_id, recorded_at desc);

-- ===== row level security =====
alter table public.profiles enable row level security;
alter table public.sites enable row level security;
alter table public.imports enable row level security;
alter table public.calls enable row level security;
alter table public.plans enable row level security;
alter table public.runs enable row level security;
alter table public.run_stops enable row level security;
alter table public.run_assignments enable row level security;
alter table public.stop_events enable row level security;
alter table public.driver_positions enable row level security;

create policy "see own profile or staff sees all" on public.profiles for select using (id = auth.uid() or public.is_staff());
create policy "admin manages profiles" on public.profiles for update using (public.my_role() = 'admin');

-- dispatchers/admins: full access to planning data
create policy staff_all on public.sites for all using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.imports for all using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.calls for all using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.plans for all using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.runs for all using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.run_stops for all using (public.is_staff()) with check (public.is_staff());
create policy staff_all on public.run_assignments for all using (public.is_staff()) with check (public.is_staff());
create policy staff_read on public.stop_events for select using (public.is_staff());
create policy staff_read on public.driver_positions for select using (public.is_staff());

-- drivers (phase 2/3): only their own assignments, and the runs/stops/calls/sites on them
create policy driver_own on public.run_assignments for select using (driver_id = auth.uid());
create policy driver_runs on public.runs for select using (exists (select 1 from public.run_assignments a where a.run_id = runs.id and a.driver_id = auth.uid()));
create policy driver_stops on public.run_stops for select using (exists (select 1 from public.run_assignments a where a.run_id = run_stops.run_id and a.driver_id = auth.uid()));
create policy driver_calls on public.calls for select using (exists (select 1 from public.run_stops s join public.run_assignments a on a.run_id = s.run_id where s.call_id = calls.id and a.driver_id = auth.uid()));
create policy driver_sites on public.sites for select using (exists (select 1 from public.calls c join public.run_stops s on s.call_id = c.id join public.run_assignments a on a.run_id = s.run_id where c.site_id = sites.id and a.driver_id = auth.uid()));
create policy driver_events on public.stop_events for insert with check (exists (select 1 from public.run_assignments a where a.id = assignment_id and a.driver_id = auth.uid()));
-- positions only while the driver's assignment is in progress (started, not finished)
create policy driver_track on public.driver_positions for insert with check (
  driver_id = auth.uid() and exists (select 1 from public.run_assignments a where a.id = assignment_id and a.driver_id = auth.uid() and a.started_at is not null and a.finished_at is null));
