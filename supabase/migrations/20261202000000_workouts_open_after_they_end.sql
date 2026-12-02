-- A finished public workout now stays out of everyone else's lists (Discover, Trending, PAX
-- profiles, likes) until it has ended on its day, not from the start of its day: one on Tuesday at
-- 6-7am shows from Tuesday at 7am (Pacific time, where Rocket's regions are). Its Q sees it as
-- always, and its link still opens it for anyone signed in (shared_workout()).

-- Minutes past midnight from a clock time like "5:15am", "5:15 AM", "5am", "05:15" or "17:30", or
-- null (the same rules as parseClock in supabase/functions/_shared/reminders.ts).
create or replace function public.clock_minutes(p_text text)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  m text[];
  hour integer;
  minute integer;
  half text;
begin
  m := regexp_match(
    trim(coalesce(p_text, '')),
    '^(\d{1,2})(?::?(\d{2}))?\s*(a\.?m?\.?|p\.?m?\.?)?$',
    'i'
  );
  if m is null then
    return null;
  end if;
  hour := m[1]::integer;
  minute := coalesce(m[2]::integer, 0);
  if minute > 59 then
    return null;
  end if;
  half := lower(left(m[3], 1));
  if half is not null then
    if hour < 1 or hour > 12 then
      return null;
    end if;
    hour := (hour % 12) + case when half = 'p' then 12 else 0 end;
  elsif hour > 23 or m[2] is null then
    return null;
  end if;
  return hour * 60 + minute;
end;
$$;

-- When a workout ends, in minutes past midnight, from its time text ("5:15am-6:00am",
-- "5:15 - 6:00 AM", "05:00-05:45"); an end without am/pm takes the start's. With only a start,
-- an hour after it; past midnight, more than a day's minutes. Null when there's no time to read
-- (the same reading as workoutTimes in supabase/functions/_shared/reminders.ts).
create or replace function public.workout_end_minutes(p_time text)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  parts text[];
  first text;
  second text;
  first_half text;
  second_half text;
  start_minutes integer;
  end_minutes integer;
begin
  if p_time is null or trim(p_time) = '' then
    return null;
  end if;
  parts := regexp_split_to_array(trim(p_time), '\s*(-|–|—|\mto\M)\s*', 'i');
  first := coalesce(parts[1], '');
  second := coalesce(parts[2], '');
  first_half := coalesce(substring(first from '(?i)[ap]\.?m?\.?\s*$'), '');
  second_half := coalesce(substring(second from '(?i)[ap]\.?m?\.?\s*$'), '');
  if second <> '' then
    end_minutes := case
      when second_half = '' and first_half <> ''
        then coalesce(public.clock_minutes(second || first_half), public.clock_minutes(second))
      else public.clock_minutes(second)
    end;
  end if;
  start_minutes := case
    when first_half = '' and second_half <> ''
      then coalesce(public.clock_minutes(first || second_half), public.clock_minutes(first))
    else public.clock_minutes(first)
  end;
  if end_minutes is not null then
    -- Past midnight ("11:30pm-12:15am"): it ends the next day.
    return end_minutes + case when end_minutes < start_minutes then 24 * 60 else 0 end;
  end if;
  return start_minutes + 60;
end;
$$;

-- The moment a workout shows for everyone: when it ends on its day, Pacific time, or the start of
-- its day when it has no time Rocket can read. Null for one with no date (always shown).
create or replace function public.workout_listed_at(p_date date, p_time text)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select case
    when p_date is null then null
    else (p_date + make_interval(mins => coalesce(public.workout_end_minutes(p_time), 0)))
      at time zone 'America/Los_Angeles'
  end;
$$;

grant execute on function public.clock_minutes(text) to authenticated;
grant execute on function public.workout_end_minutes(text) to authenticated;
grant execute on function public.workout_listed_at(date, text) to authenticated;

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
      and (date is null or public.workout_listed_at(date, time) <= now())
    )
    or (select auth.uid()) = author_id
  );
