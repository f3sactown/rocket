-- A finished workout with no date is saved for later: it isn't listed for anyone else (Discover,
-- Trending, PAX profiles, likes) until it's scheduled with a date, and then from when it has
-- ended (see 20261202000000_workouts_open_after_they_end.sql). Its Q sees it as always, and its
-- link still opens it for anyone signed in (shared_workout()).

-- Replace every existing read rule on workouts (whatever it was named), so only this one decides.
do $$
declare
  p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'workouts' and cmd = 'SELECT'
  loop
    execute format('drop policy %I on public.workouts', p.policyname);
  end loop;
end $$;

create policy "Read public workouts once they've ended, and your own"
  on public.workouts for select to authenticated
  using (
    (
      status = 'published'
      and visibility = 'public'
      and date is not null
      and public.workout_listed_at(date, time) <= now()
    )
    or (select auth.uid()) = author_id
  );
