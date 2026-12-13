-- PAX merges: an admin's answer to whether a PAX in one region is the same person as a PAX in
-- another (the same name in two regions isn't taken to be one PAX on its own). Each row joins
-- (same) or keeps apart (not same) two of them, by region and name (in lower case). The PAX page
-- reads them to group names; only admins add or remove them, on the Admin page.
create table if not exists public.pax_merges (
  id uuid primary key default gen_random_uuid(),
  region_a uuid not null references public.regions (id) on delete cascade,
  name_a text not null,
  region_b uuid not null references public.regions (id) on delete cascade,
  name_b text not null,
  same boolean not null,
  decided_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (region_a, name_a, region_b, name_b)
);

alter table public.pax_merges enable row level security;

drop policy if exists "Signed-in users can read PAX merges" on public.pax_merges;
create policy "Signed-in users can read PAX merges"
  on public.pax_merges for select to authenticated using (true);

drop policy if exists "Admins can add PAX merges" on public.pax_merges;
create policy "Admins can add PAX merges"
  on public.pax_merges for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins can change PAX merges" on public.pax_merges;
create policy "Admins can change PAX merges"
  on public.pax_merges for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Admins can remove PAX merges" on public.pax_merges;
create policy "Admins can remove PAX merges"
  on public.pax_merges for delete to authenticated using (public.is_admin());

-- Each change goes in the admin log.
create or replace function public.log_pax_merge()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  row public.pax_merges := coalesce(new, old);
begin
  perform public.admin_note(
    case
      when tg_op = 'DELETE' then 'pax_merge_removed'
      when row.same then 'pax_merged'
      else 'pax_kept_apart'
    end,
    row.name_a || ' / ' || row.name_b,
    jsonb_build_object('region_a', row.region_a, 'region_b', row.region_b)
  );
  return row;
end;
$$;

drop trigger if exists pax_merges_log on public.pax_merges;
create trigger pax_merges_log
  after insert or update or delete on public.pax_merges
  for each row execute function public.log_pax_merge();
