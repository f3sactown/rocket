-- A finished workout saved for later has no date (and may have no AO yet): it only needs a title.
-- One with a date still needs its AO, as before.
alter table public.workouts drop constraint if exists workouts_completed_complete;
alter table public.workouts add constraint workouts_completed_complete check (
  status = 'draft'
  or (title <> '' and (date is null or ao <> ''))
);
