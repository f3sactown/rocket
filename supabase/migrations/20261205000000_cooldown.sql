-- A Cooldown section after the workout (FiA's forms show it; F3's don't), in workouts and
-- backblasts, shared between a workout and its backblast like their other sections (the linking
-- functions from 20261203000000_workout_announcements.sql are redefined here with cooldown added).
-- It can be saved as a section template too.

alter table public.workouts add column if not exists cooldown text;
alter table public.backblasts add column if not exists cooldown text;

alter table public.section_templates drop constraint if exists section_templates_section_check;
alter table public.section_templates add constraint section_templates_section_check check (
  section in (
    'introduction', 'warmup', 'thang', 'cooldown', 'attendees',
    'announcements', 'wordsOfWisdom', 'thirdF', 'secondF'
  )
);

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
      cooldown = b.cooldown,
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
    new.cooldown := coalesce(
      nullif(btrim(coalesce(new.cooldown, '')), ''), w.cooldown);
    new.announcements := coalesce(
      nullif(btrim(coalesce(new.announcements, '')), ''), w.announcements);
    new.words_of_wisdom := coalesce(
      nullif(btrim(coalesce(new.words_of_wisdom, '')), ''), w.words_of_wisdom);
    perform public.backblast_to_workout(new);
    return new;
  end if;

  if (new.title, new.date, new.ao, new.address, new.time, new.introduction, new.warmup,
      new.thang, new.thangs, new.cooldown, new.announcements, new.words_of_wisdom)
    is distinct from
     (old.title, old.date, old.ao, old.address, old.time, old.introduction, old.warmup,
      old.thang, old.thangs, old.cooldown, old.announcements, old.words_of_wisdom) then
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
      new.thang, new.thangs, new.cooldown, new.announcements, new.words_of_wisdom)
    is not distinct from
     (old.title, old.date, old.ao, old.address, old.time, old.introduction, old.warmup,
      old.thang, old.thangs, old.cooldown, old.announcements, old.words_of_wisdom) then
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
      cooldown = new.cooldown,
      announcements = new.announcements,
      words_of_wisdom = new.words_of_wisdom
  where b.workout_id = new.id
    and b.author_id = new.author_id;
  perform set_config('rocket.syncing', 'off', true);
  return null;
end;
$$;
