-- Keep every detail of an upload, and auto-delete uploads older than 90 days
-- unless a saved plan uses them.
alter table public.calls
  add column if not exists postal text,
  add column if not exists owns text,
  add column if not exists freq_days text,
  add column if not exists start_date text,
  add column if not exists file_name text;
create index if not exists calls_import_id_id on public.calls(import_id, id);

create or replace function private.prune_old_imports() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.imports i
   where i.created_at < now() - interval '90 days'
     and not exists (select 1 from public.plans p where p.import_id = i.id);
  return null;
end $$;
revoke execute on function private.prune_old_imports() from public, anon, authenticated;

drop trigger if exists prune_imports on public.imports;
create trigger prune_imports after insert on public.imports
  for each statement execute function private.prune_old_imports();
