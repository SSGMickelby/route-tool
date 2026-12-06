create schema if not exists private;
grant usage on schema private to authenticated;
alter function public.my_role() set schema private;
alter function public.is_staff() set schema private;
create or replace function private.is_staff() returns boolean
language sql stable security definer set search_path = public as
$$ select coalesce(private.my_role() in ('admin','dispatcher'), false) $$;
revoke execute on function private.my_role() from public, anon;
revoke execute on function private.is_staff() from public, anon;
grant execute on function private.my_role() to authenticated;
grant execute on function private.is_staff() to authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
create or replace function public.current_role_name() returns text
language sql stable security invoker set search_path = public as
$$ select role::text from public.profiles where id = auth.uid() $$;
revoke execute on function public.current_role_name() from public, anon;
grant execute on function public.current_role_name() to authenticated;
