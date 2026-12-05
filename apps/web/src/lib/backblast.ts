import {
  parseTimer,
  thangText,
  type Attendee,
  type AttendeeKind,
  type Backblast,
  type Thang,
  type Workout,
} from "@rocket/core";
import { isOffline } from "./connection";
import { readPocket } from "./pocket";
import { createClient } from "./supabase/client";
import type { Database, Json } from "./supabase/database.types";

type BackblastRow = Database["public"]["Tables"]["backblasts"]["Row"];
export type WorkoutRow = Database["public"]["Tables"]["workouts"]["Row"];

const KINDS: AttendeeKind[] = ["pax", "visitor", "fng", "2.0"];

/** Keep only well-formed attendees from untrusted JSON (form input or the database). */
export function parseAttendees(value: Json | unknown): Attendee[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): Attendee[] => {
    if (!item || typeof item !== "object") return [];
    const { name, kind, region, invitedBy } = item as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim()) return [];
    if (!KINDS.includes(kind as AttendeeKind)) return [];
    const attendee: Attendee = {
      name: name.trim(),
      kind: kind as AttendeeKind,
    };
    if (kind === "visitor" && typeof region === "string" && region.trim())
      attendee.region = region.trim();
    if (kind === "fng" && typeof invitedBy === "string" && invitedBy.trim())
      attendee.invitedBy = invitedBy.trim();
    return [attendee];
  });
}

export function fromRow(row: BackblastRow): Backblast {
  return {
    title: row.title,
    date: row.date ?? "",
    ao: row.ao,
    address: row.address ?? undefined,
    time: row.time ?? undefined,
    weather: row.weather ?? undefined,
    q: row.q,
    introduction: row.introduction ?? undefined,
    warmup: row.warmup ?? undefined,
    // Shared with its workout (timers and music included), written out as the workout's is.
    thang: (() => {
      const thangs = parseThangs(row.thangs, row.thang);
      return row.thangs && (row.thangs as unknown[]).length
        ? thangText(thangs)
        : (row.thang ?? undefined);
    })(),
    thangs:
      row.thangs && (row.thangs as unknown[]).length
        ? parseThangs(row.thangs, row.thang)
        : undefined,
    cooldown: row.cooldown ?? undefined,
    notes: row.notes ?? undefined,
    attendees: parseAttendees(row.attendees),
    announcements: row.announcements ?? undefined,
    wordsOfWisdom: row.words_of_wisdom ?? undefined,
    secondF: row.second_f ?? undefined,
    workoutId: row.workout_id ?? undefined,
  };
}

export function toInsert(
  backblast: Backblast,
): Database["public"]["Tables"]["backblasts"]["Insert"] {
  const text = (value: string | undefined) => value?.trim() || null;
  return {
    title: backblast.title.trim(),
    date: backblast.date || null,
    ao: backblast.ao.trim(),
    address: text(backblast.address),
    time: text(backblast.time),
    weather: text(backblast.weather),
    q: backblast.q.trim(),
    introduction: text(backblast.introduction),
    warmup: text(backblast.warmup),
    // Like a workout's: the thangs (timers and music) with their text written out.
    thang: backblast.thangs
      ? text(thangText(backblast.thangs))
      : text(backblast.thang),
    thangs: cleanThangs(backblast.thangs) as unknown as Json,
    cooldown: text(backblast.cooldown),
    notes: text(backblast.notes),
    attendees: parseAttendees(backblast.attendees) as unknown as Json,
    announcements: text(backblast.announcements),
    words_of_wisdom: text(backblast.wordsOfWisdom),
    // The Third F section is gone; saving clears any old one.
    third_f: null,
    second_f: text(backblast.secondF),
    workout_id: backblast.workoutId ?? null,
  };
}

/** Thangs as saved: empty ones left out, music kept only once it's a full link. */
function cleanThangs(thangs: Thang[] | undefined): Thang[] {
  return (thangs ?? [])
    .filter((t) => t.text.trim() || t.timer || t.music)
    .map((t) =>
      t.music && !/^https?:\/\/\S+$/i.test(t.music.url.trim())
        ? { ...t, music: undefined }
        : t,
    );
}

/** A workout from its row; its notes are kept apart (see loadWorkoutNotes). */
export function fromWorkoutRow(row: WorkoutRow, notes?: string): Workout {
  return {
    title: row.title,
    date: row.date ?? "",
    ao: row.ao,
    address: row.address ?? undefined,
    time: row.time ?? undefined,
    q: "",
    attendees: [],
    introduction: row.introduction ?? undefined,
    warmup: row.warmup ?? undefined,
    // Written out from the thangs each time, so it's current (music included) even for
    // workouts saved before the text changed.
    thang: (() => {
      const thangs = parseThangs(row.thangs, row.thang);
      return thangs.length ? thangText(thangs) : (row.thang ?? undefined);
    })(),
    thangs: parseThangs(row.thangs, row.thang),
    cooldown: row.cooldown ?? undefined,
    visibility: row.visibility ?? "public",
    reusedFrom: row.reused_from ?? undefined,
    originalAuthorId: row.original_author_id ?? undefined,
    notes: notes || undefined,
    // Shared with its backblast (a change to either is made to the other).
    announcements: row.announcements ?? undefined,
    wordsOfWisdom: row.words_of_wisdom ?? undefined,
  };
}

export function toWorkoutInsert(
  workout: Workout,
): Database["public"]["Tables"]["workouts"]["Insert"] {
  const text = (value: string | undefined) => value?.trim() || null;
  return {
    title: workout.title.trim(),
    date: workout.date || null,
    ao: workout.ao.trim(),
    address: text(workout.address),
    time: text(workout.time),
    introduction: text(workout.introduction),
    warmup: text(workout.warmup),
    // The written-out text goes in `thang`, for backblasts and the output.
    thang: workout.thangs
      ? text(thangText(workout.thangs))
      : text(workout.thang),
    thangs: cleanThangs(workout.thangs) as unknown as Json,
    cooldown: text(workout.cooldown),
    announcements: text(workout.announcements),
    words_of_wisdom: text(workout.wordsOfWisdom),
    reused_from: workout.reusedFrom ?? null,
    original_author_id: workout.originalAuthorId ?? null,
  };
}

/**
 * One workout by its ID, with `columns` selected, as its link opens it. Others' public workouts
 * dated after today aren't listed until their day, so when the plain read finds nothing this asks
 * `shared_workout`, which returns a finished public workout whatever its date (or your own).
 */
export async function workoutById<T = WorkoutRow>(
  id: string,
  columns = "*",
): Promise<{ data: T | null; error: { message: string } | null }> {
  // Offline: your own recent ones are on the phone (lib/pocket.ts).
  const onPhone = async () => {
    const found = (await readPocket())?.workouts.find((w) => w.id === id);
    return found ? { data: found as unknown as T, error: null } : null;
  };
  if (isOffline()) {
    const kept = await onPhone();
    if (kept) return kept;
  }
  const answer = await workoutByIdFresh<T>(id, columns).catch(
    (error: Error) => ({ data: null, error: { message: error.message } }),
  );
  if (answer.error) return (await onPhone()) ?? answer;
  return answer;
}

async function workoutByIdFresh<T>(
  id: string,
  columns: string,
): Promise<{ data: T | null; error: { message: string } | null }> {
  const supabase = createClient();
  const listed = await supabase
    .from("workouts")
    .select(columns)
    .eq("id", id)
    .maybeSingle();
  if (listed.error || listed.data)
    return listed as unknown as {
      data: T | null;
      error: { message: string } | null;
    };
  const linked = await supabase
    .rpc("shared_workout", { p_id: id })
    .select(columns)
    .maybeSingle();
  return linked as unknown as {
    data: T | null;
    error: { message: string } | null;
  };
}

/**
 * A workout's sections, for copying into a backblast; an error message if it can't be read, or
 * (with `authorId`) if it isn't that person's workout.
 */
export async function loadWorkout(
  id: string,
  authorId?: string,
): Promise<Workout | string> {
  const { data, error } = await workoutById(id);
  if (error) return error.message;
  if (!data) return "That workout is gone or isn't shared.";
  if (authorId && data.author_id !== authorId)
    return "You can only write a backblast for your own workout.";
  return fromWorkoutRow(data);
}

/**
 * A workout's notes, which only its Q can read: empty for anyone else, or when there are none.
 */
export async function loadWorkoutNotes(workoutId: string): Promise<string> {
  if (isOffline()) return (await readPocket())?.notes[workoutId] ?? "";
  const { data } = await createClient()
    .from("workout_notes")
    .select("body")
    .eq("workout_id", workoutId)
    .maybeSingle();
  return data?.body ?? "";
}

/**
 * One of your backblasts (or workouts) by ID, fresh with a connection; offline, or if it can't be
 * loaded, your recent ones on the phone (lib/pocket.ts). `load` is the usual query.
 */
export async function rowOrPocket<
  R extends { data: unknown; error: { message: string } | null },
>(
  kind: "workout" | "backblast",
  id: string,
  load: () => PromiseLike<R>,
): Promise<R> {
  const onPhone = async () => {
    const pocket = await readPocket();
    const rows = kind === "workout" ? pocket?.workouts : pocket?.backblasts;
    const found = rows?.find((r) => r.id === id);
    return found ? ({ data: found, error: null } as unknown as R) : null;
  };
  if (isOffline()) {
    const kept = await onPhone();
    if (kept) return kept;
  }
  const answer = await Promise.resolve(load()).catch(
    (error: Error) =>
      ({ data: null, error: { message: error.message } }) as unknown as R,
  );
  if (answer.error) return (await onPhone()) ?? answer;
  return answer;
}

/** Saves a workout's private notes. */
export async function saveWorkoutNotes(workoutId: string, body: string) {
  const { error } = await createClient()
    .from("workout_notes")
    .upsert(
      { workout_id: workoutId, body: body.trim() },
      { onConflict: "workout_id" },
    );
  if (error) throw error;
}

/** A workout's thangs from the database, or its older single thang text as one thang. */
export function parseThangs(
  value: Json | unknown,
  thang?: string | null,
): Thang[] {
  const list = Array.isArray(value)
    ? value.flatMap((item): Thang[] => {
        if (!item || typeof item !== "object") return [];
        const { text, timer, seconds, music } = item as Record<string, unknown>;
        if (typeof text !== "string") return [];
        // Thangs saved before there were kinds of timer had just a countdown length.
        const parsed =
          parseTimer(timer) ??
          (typeof seconds === "number" && seconds > 0
            ? ({ type: "countdown", seconds } as const)
            : undefined);
        const link = parseMusic(music);
        return [
          {
            text,
            ...(parsed ? { timer: parsed } : {}),
            ...(link ? { music: link } : {}),
          },
        ];
      })
    : [];
  if (list.length) return list;
  return thang?.trim() ? [{ text: thang }] : [];
}

/** A thang's music link from stored data, if it's a web address. */
function parseMusic(value: unknown): Thang["music"] {
  if (!value || typeof value !== "object") return undefined;
  const { url, title } = value as Record<string, unknown>;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url.trim()))
    return undefined;
  return typeof title === "string" && title.trim()
    ? { url: url.trim(), title: title.trim() }
    : { url: url.trim() };
}
