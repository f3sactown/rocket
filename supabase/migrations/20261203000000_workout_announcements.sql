-- A workout has Announcements again (optional, just before Words of Wisdom), and they're one with
-- its backblast's: like the title, basics and workout sections, a change to either is made to the
-- other (see 20261117000000_backblast_shares_workout.sql, whose functions are redefined here with
-- announcements added).

create or replace function public.backblast_to_workout(b public.backblasts)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform set_config('rocket.syncing', 'on', true);
  update public.workouts w
  set title = b.title,
      date = b.date,
      ao = b.ao,
      address = b.address,
      time = b.time,
      introduction = b.introduction,
      warmup = b.warmup,
      thang = b.thang,
      thangs = case
        when b.thangs <> '[]'::jsonb then b.thangs
        when b.thang is distinct from w.thang then '[]'::jsonb
        else w.thangs
      end,
      announcements = b.announcements,
      words_of_wisdom = b.words_of_wisdom
  where w.id = b.workout_id
    and w.author_id = b.author_id;
  perform set_config('rocket.syncing', 'off', true);
end;
$$;

create or replace function public.backblast_share_workout()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  w public.workouts;
  blank_thangs boolean;
begin
  if coalesce(current_setting('rocket.syncing', true), '') = 'on'
    or new.workout_id is null then
    return new;
  end if;
  select * into w from public.workouts where id = new.workout_id;
  if not found or w.author_id <> new.author_id then
    return new;
  end if;

  if tg_op = 'INSERT' or new.workout_id is distinct from old.workout_id then
    blank_thangs := new.thangs = '[]'::jsonb
      and (new.thang is null or new.thang is not distinct from w.thang);
    new.title := coalesce(nullif(btrim(new.title), ''), w.title);
    new.date := coalesce(new.date, w.date);
    new.ao := coalesce(nullif(btrim(new.ao), ''), w.ao);
    new.address := coalesce(nullif(btrim(coalesce(new.address, '')), ''), w.address);
    new.time := coalesce(nullif(btrim(coalesce(new.time, '')), ''), w.time);
    new.introduction := coalesce(
      nullif(btrim(coalesce(new.introduction, '')), ''), w.introduction);
    new.warmup := coalesce(nullif(btrim(coalesce(new.warmup, '')), ''), w.warmup);
    new.thang := coalesce(nullif(btrim(coalesce(new.thang, '')), ''), w.thang);
    if blank_thangs then
      new.thangs := w.thangs;
    end if;
    new.announcements := coalesce(
      nullif(btrim(coalesce(new.announcements, '')), ''), w.announcements);
    new.words_of_wisdom := coalesce(
      nullif(btrim(coalesce(new.words_of_wisdom, '')), ''), w.words_of_wisdom);
    perform public.backblast_to_workout(new);
    return new;
  end if;

  if (new.title, new.date, new.ao, new.address, new.time, new.introduction, new.warmup,
      new.thang, new.thangs, new.announcements, new.words_of_wisdom)
    is distinct from
     (old.title, old.date, old.ao, old.address, old.time, old.introduction, old.warmup,
      old.thang, old.thangs, old.announcements, old.words_of_wisdom) then
    perform public.backblast_to_workout(new);
  end if;
  return new;
end;
$$;

create or replace function public.workout_share_backblasts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('rocket.syncing', true), '') = 'on' then
    return null;
  end if;
  if (new.title, new.date, new.ao, new.address, new.time, new.introduction, new.warmup,
      new.thang, new.thangs, new.announcements, new.words_of_wisdom)
    is not distinct from
     (old.title, old.date, old.ao, old.address, old.time, old.introduction, old.warmup,
      old.thang, old.thangs, old.announcements, old.words_of_wisdom) then
    return null;
  end if;
  perform set_config('rocket.syncing', 'on', true);
  update public.backblasts b
  set title = new.title,
      date = new.date,
      ao = new.ao,
      address = new.address,
      time = new.time,
      introduction = new.introduction,
      warmup = new.warmup,
      thang = new.thang,
      thangs = new.thangs,
      announcements = new.announcements,
      words_of_wisdom = new.words_of_wisdom
  where b.workout_id = new.id
    and b.author_id = new.author_id;
  perform set_config('rocket.syncing', 'off', true);
  return null;
end;
$$;

-- Pairs already linked: a backblast's announcements go to its workout (workouts had none), and a
-- workout's to a backblast without any.
do $$
begin
  perform set_config('rocket.syncing', 'on', true);
  update public.workouts w
  set announcements = b.announcements
  from public.backblasts b
  where b.workout_id = w.id
    and b.author_id = w.author_id
    and nullif(btrim(coalesce(w.announcements, '')), '') is null
    and nullif(btrim(coalesce(b.announcements, '')), '') is not null;
  update public.backblasts b
  set announcements = w.announcements
  from public.workouts w
  where b.workout_id = w.id
    and b.author_id = w.author_id
    and nullif(btrim(coalesce(b.announcements, '')), '') is null
    and nullif(btrim(coalesce(w.announcements, '')), '') is not null;
  perform set_config('rocket.syncing', 'off', true);
end;
$$;
