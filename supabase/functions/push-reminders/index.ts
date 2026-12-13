// Rocket's push notifications (Web Push). Called every 5 minutes by the database (pg_cron, see
// the push_notifications migration) to send what's due:
//   - workout reminders for the Q: the day before, before it starts, and for its backblast after;
//   - nudges to finish a draft;
//   - someone liked or reused your workout (not saying who), as it happens or summed up daily or weekly;
//   - a new PAX in your region joined Rocket.
// Each goes out once (notification_log). The app also calls it for the public key ("key") and to
// send a test to the signed-in user's devices ("test").
//
// Needs the secrets VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT (a mailto: address);
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import webpush from "npm:web-push@3.6.7";
import {
  addDays,
  countWords,
  dueReminders,
  dueSummary,
  normalizeSettings,
  type Notice,
  type ReminderDraft,
  type ReminderWorkout,
  workoutTimes,
} from "../_shared/reminders.ts";
import { describeWeather, fetchWeather, placeKey } from "../_shared/weather.ts";

const PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com";
const DEFAULT_ZONE = "America/Los_Angeles";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

interface Subscription {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

type Outgoing = Notice & { user_id: string };

const HOUR = 60 * 60 * 1000;

function fail(error: { message: string } | null) {
  if (error) throw new Error(error.message);
}

/** Sends one notification to every device of its user; drops devices that have gone away. */
async function deliver(
  notice: Outgoing,
  subscriptions: Subscription[],
): Promise<number> {
  let sent = 0;
  const payload = JSON.stringify({
    title: notice.title,
    body: notice.body,
    url: notice.url,
    tag: `${notice.kind}:${notice.ref}`,
  });
  for (const s of subscriptions.filter((s) => s.user_id === notice.user_id)) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 6 * 60 * 60 },
      );
      sent++;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      // The browser unsubscribed or the subscription expired.
      if (status === 404 || status === 410)
        await db.from("push_subscriptions").delete().eq("id", s.id);
      else console.error("push failed", status, (error as Error).message);
    }
  }
  return sent;
}

/** Everything due now, for every user with a device signed up. */
async function collect(subscriptions: Subscription[]): Promise<Outgoing[]> {
  const now = Date.now();
  const users = [...new Set(subscriptions.map((s) => s.user_id))];
  if (!users.length) return [];

  const { data: settingsRows, error: settingsError } = await db
    .from("notification_settings")
    .select("user_id, settings, time_zone")
    .in("user_id", users);
  fail(settingsError);
  const prefs = new Map(
    users.map((id) => {
      const row = settingsRows?.find((r) => r.user_id === id);
      return [
        id,
        {
          settings: normalizeSettings(row?.settings),
          timeZone: row?.time_zone || DEFAULT_ZONE,
        },
      ];
    }),
  );

  // Finished workouts from yesterday to two days out (in UTC; each user's own time zone decides).
  const today = new Date(now).toISOString().slice(0, 10);
  const [workouts, drafts, draftBackblasts] = await Promise.all([
    db
      .from("workouts")
      .select("id, author_id, title, ao, date, time, address")
      .in("author_id", users)
      .eq("status", "published")
      .gte("date", addDays(today, -1))
      .lte("date", addDays(today, 2)),
    db
      .from("workouts")
      .select("id, author_id, title, created_at")
      .in("author_id", users)
      .eq("status", "draft")
      .gte("created_at", new Date(now - 32 * 24 * HOUR).toISOString()),
    db
      .from("backblasts")
      .select("id, author_id, title, created_at")
      .in("author_id", users)
      .eq("status", "draft")
      .gte("created_at", new Date(now - 32 * 24 * HOUR).toISOString()),
  ]);
  fail(workouts.error);
  fail(drafts.error);
  fail(draftBackblasts.error);

  const workoutIds = [
    ...(workouts.data ?? []).map((w) => w.id),
    ...(drafts.data ?? []).map((w) => w.id),
  ];
  const backblastIds = (draftBackblasts.data ?? []).map((b) => b.id);
  const [written, archivedWorkouts, archivedBackblasts] = await Promise.all([
    workoutIds.length
      ? db
          .from("backblasts")
          .select("workout_id, author_id")
          .in("workout_id", workoutIds)
          .eq("status", "published")
      : { data: [], error: null },
    workoutIds.length
      ? db
          .from("workout_archives")
          .select("workout_id, user_id")
          .in("workout_id", workoutIds)
      : { data: [], error: null },
    backblastIds.length
      ? db
          .from("backblast_archives")
          .select("backblast_id, user_id")
          .in("backblast_id", backblastIds)
      : { data: [], error: null },
  ]);
  fail(written.error);
  fail(archivedWorkouts.error);
  fail(archivedBackblasts.error);
  const archived = new Set([
    ...(archivedWorkouts.data ?? []).map(
      (a: { workout_id: string; user_id: string }) =>
        `${a.user_id}:${a.workout_id}`,
    ),
    ...(archivedBackblasts.data ?? []).map(
      (a: { backblast_id: string; user_id: string }) =>
        `${a.user_id}:${a.backblast_id}`,
    ),
  ]);
  const live = <T extends { id: string; author_id: string }>(
    rows: T[] | null,
  ) => (rows ?? []).filter((r) => !archived.has(`${r.author_id}:${r.id}`));

  const out: Outgoing[] = [];
  for (const user of users) {
    const { settings, timeZone } = prefs.get(user)!;
    const mine = <T extends { author_id: string }>(rows: T[]) =>
      rows.filter((r) => r.author_id === user);
    const hasBackblast = new Set(
      (written.data ?? [])
        .filter((b: { author_id: string }) => b.author_id === user)
        .map((b: { workout_id: string }) => b.workout_id),
    );
    const userDrafts: ReminderDraft[] = [
      ...mine(live(drafts.data)).map((d) => ({
        ...d,
        kind: "workout" as const,
      })),
      ...mine(live(draftBackblasts.data)).map((d) => ({
        ...d,
        kind: "backblast" as const,
      })),
    ];
    for (const notice of dueReminders({
      now,
      settings,
      timeZone,
      workouts: mine(live(workouts.data)) as ReminderWorkout[],
      drafts: userDrafts,
      hasBackblast,
    }))
      out.push({ ...notice, user_id: user });
  }

  await addForecasts(out, workouts.data ?? []);
  out.push(...(await social(users, prefs, now)));
  out.push(...(await newPax(users, prefs, now)));
  return out;
}

/**
 * The day-before reminder ends with the forecast at the AO for the workout's start, when Rocket
 * knows where the AO is (place_coordinates) and Open-Meteo answers; without it, it goes as it is.
 */
async function addForecasts(
  notices: Outgoing[],
  workouts: {
    id: string;
    date: string | null;
    time: string | null;
    address: string | null;
  }[],
) {
  const dayBefore = notices.filter((n) => n.kind === "day_before");
  if (!dayBefore.length) return;
  const byId = new Map(workouts.map((w) => [w.id, w]));
  const keys = [
    ...new Set(
      dayBefore
        .map((n) => byId.get(n.ref.split(":")[0]!)?.address?.trim())
        .filter((a): a is string => !!a)
        .map(placeKey),
    ),
  ];
  if (!keys.length) return;
  const { data, error } = await db
    .from("place_coordinates")
    .select("address, latitude, longitude")
    .in("address", keys);
  if (error) {
    console.error("place coordinates", error.message);
    return;
  }
  const places = new Map(
    (data ?? [])
      .filter((p) => p.latitude !== null && p.longitude !== null)
      .map((p) => [p.address, p as { latitude: number; longitude: number }]),
  );
  for (const notice of dayBefore) {
    const workout = byId.get(notice.ref.split(":")[0]!);
    const place =
      workout?.address && workout.date
        ? places.get(placeKey(workout.address))
        : undefined;
    if (!workout?.date || !place) continue;
    const weather = await fetchWeather({
      latitude: place.latitude,
      longitude: place.longitude,
      date: workout.date,
      startMinutes: workoutTimes(workout.time).start,
      // The day before: tomorrow's forecast, so "today" is the day before it.
      today: addDays(workout.date, -1),
    });
    if (weather)
      notice.body = `${notice.body} Forecast: ${describeWeather(weather)}.`;
  }
}

type Prefs = Map<
  string,
  { settings: ReturnType<typeof normalizeSettings>; timeZone: string }
>;

/**
 * Likes and reuses of someone's workouts by other PAX, without saying who: each one in the last
 * hour, for those who want them as they happen, or a daily or weekly summary when it's due.
 */
async function social(
  users: string[],
  prefs: Prefs,
  now: number,
): Promise<Outgoing[]> {
  const wanted = users.filter((u) => prefs.get(u)!.settings.social.on);
  const each = new Set(
    wanted.filter((u) => prefs.get(u)!.settings.social.every === "each"),
  );
  const summaries = new Map(
    wanted.flatMap((u) => {
      const { settings, timeZone } = prefs.get(u)!;
      const due = dueSummary(now, settings.social.every, timeZone);
      return due ? [[u, due] as const] : [];
    }),
  );
  if (!each.size && !summaries.size) return [];
  const since = new Date(
    Math.min(now - HOUR, ...[...summaries.values()].map((d) => d.from)),
  ).toISOString();
  const [likes, reuses] = await Promise.all([
    db
      .from("workout_likes")
      .select("workout_id, user_id, created_at")
      .gte("created_at", since),
    db
      .from("workouts")
      .select("id, author_id, reused_from, created_at")
      .not("reused_from", "is", null)
      .gte("created_at", since),
  ]);
  fail(likes.error);
  fail(reuses.error);
  const targets = [
    ...(likes.data ?? []).map((l) => l.workout_id),
    ...(reuses.data ?? []).map((r) => r.reused_from as string),
  ];
  if (!targets.length) return [];
  const { data: originals, error } = await db
    .from("workouts")
    .select("id, author_id, title")
    .in("id", [...new Set(targets)])
    .in("author_id", [...each, ...summaries.keys()]);
  fail(error);
  const byId = new Map((originals ?? []).map((w) => [w.id, w]));
  // A FiA PAX gets FiA's words ("🫧x2'd" for "reused"), by their region (or "all FiA regions").
  const { data: owners } = await db
    .from("profiles")
    .select(
      "id, region_scope, region:regions!profiles_region_id_fkey(language)",
    )
    .in("id", [...new Set((originals ?? []).map((w) => w.author_id))]);
  const fia = new Set(
    (owners ?? [])
      .filter(
        (o) =>
          (o.region as { language?: string } | null)?.language === "fia" ||
          o.region_scope === "fia",
      )
      .map((o) => o.id),
  );
  // Every like and reuse, on whose workout and when (your own don't count).
  const events = [
    ...(likes.data ?? []).map((l) => ({
      kind: "like" as const,
      workout: byId.get(l.workout_id),
      by: l.user_id,
      at: Date.parse(l.created_at),
      ref: `${l.workout_id}:${l.user_id}`,
    })),
    ...(reuses.data ?? []).map((r) => ({
      kind: "reuse" as const,
      workout: byId.get(r.reused_from as string),
      by: r.author_id,
      at: Date.parse(r.created_at),
      ref: r.id,
    })),
  ].filter((e) => e.workout && e.workout.author_id !== e.by);

  const out: Outgoing[] = [];
  for (const e of events) {
    const w = e.workout!;
    if (!each.has(w.author_id) || e.at < now - HOUR) continue;
    const reused = fia.has(w.author_id) ? "🫧x2'd" : "reused";
    out.push({
      user_id: w.author_id,
      kind: e.kind,
      ref: e.ref,
      title:
        e.kind === "like"
          ? "Someone liked your workout"
          : `Someone ${reused} your workout`,
      body: w.title?.trim() || "Untitled workout",
      url: `workout/?id=${w.id}`,
    });
  }
  for (const [user, due] of summaries) {
    const counts = new Map<
      string,
      { title: string; likes: number; reuses: number }
    >();
    for (const e of events) {
      const w = e.workout!;
      if (w.author_id !== user || e.at < due.from || e.at >= due.to) continue;
      const c = counts.get(w.id) ?? {
        title: w.title?.trim() || "Untitled workout",
        likes: 0,
        reuses: 0,
      };
      if (e.kind === "like") c.likes++;
      else c.reuses++;
      counts.set(w.id, c);
    }
    if (!counts.size) continue;
    const isFia = fia.has(user);
    const list = [...counts.values()].sort(
      (a, b) => b.likes + b.reuses - (a.likes + a.reuses),
    );
    const total = countWords(
      list.reduce((n, c) => n + c.likes, 0),
      list.reduce((n, c) => n + c.reuses, 0),
      isFia,
    );
    const ids = [...counts.keys()];
    out.push({
      user_id: user,
      kind: "social_summary",
      ref: due.ref,
      title: `Your workouts got ${total} ${due.ref.startsWith("week") ? "this week" : "today"}`,
      body: list
        .map((c) => `${c.title}: ${countWords(c.likes, c.reuses, isFia)}`)
        .join(". "),
      url: ids.length === 1 ? `workout/?id=${ids[0]}` : "workouts/",
    });
  }
  return out;
}

/** PAX who joined Rocket in the last day, told to others in their region (or organization). */
async function newPax(
  users: string[],
  prefs: Prefs,
  now: number,
): Promise<Outgoing[]> {
  const wanted = users.filter((u) => prefs.get(u)!.settings.newPax.on);
  if (!wanted.length) return [];
  const { data: joined, error } = await db
    .from("profiles")
    .select(
      "id, name, created_at, region_id, region:regions!profiles_region_id_fkey(name, language)",
    )
    .gte("created_at", new Date(now - 24 * HOUR).toISOString())
    .not("region_id", "is", null);
  fail(error);
  if (!joined?.length) return [];
  const { data: recipients, error: recipientsError } = await db
    .from("profiles")
    .select("id, region_id, region_scope")
    .in("id", wanted);
  fail(recipientsError);
  const out: Outgoing[] = [];
  for (const pax of joined) {
    const region = pax.region as unknown as {
      name: string;
      language: string;
    } | null;
    if (!pax.name?.trim() || !region) continue;
    for (const r of recipients ?? []) {
      if (r.id === pax.id) continue;
      // Same region, or someone who chose all of that organization's regions.
      if (r.region_id !== pax.region_id && r.region_scope !== region.language)
        continue;
      out.push({
        user_id: r.id,
        kind: "new_pax",
        ref: pax.id,
        title: `${pax.name.trim()} joined Rocket`,
        body: `New in ${region.name}. Say hello at the next workout.`,
        url: `pax/profile/?name=${encodeURIComponent(pax.name.trim())}&org=${region.language}&region=${encodeURIComponent(region.name)}`,
      });
    }
  }
  return out;
}

/** Sends everything due that hasn't gone out before. */
async function run() {
  const { data: subscriptions, error } = await db
    .from("push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth");
  fail(error);
  const due = await collect(subscriptions ?? []);
  if (!due.length) return { due: 0, sent: 0 };
  // Claim each one in the log first, so a second run at the same time can't send it again.
  const { data: claimed, error: claimError } = await db
    .from("notification_log")
    .upsert(
      due.map(({ user_id, kind, ref }) => ({ user_id, kind, ref })),
      { onConflict: "user_id,kind,ref", ignoreDuplicates: true },
    )
    .select("user_id, kind, ref");
  fail(claimError);
  const fresh = due.filter((n) =>
    claimed?.some(
      (c) => c.user_id === n.user_id && c.kind === n.kind && c.ref === n.ref,
    ),
  );
  let sent = 0;
  for (const notice of fresh)
    sent += await deliver(notice, subscriptions ?? []);
  return { due: due.length, new: fresh.length, sent };
}

/** A test notification to the signed-in user's devices. */
async function test(req: Request) {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  const { data, error } = await db.auth.getUser(token ?? "");
  if (error || !data.user) return json({ error: "Sign in first." }, 401);
  const { data: subscriptions, error: subsError } = await db
    .from("push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth")
    .eq("user_id", data.user.id);
  fail(subsError);
  const sent = await deliver(
    {
      user_id: data.user.id,
      kind: "test",
      ref: String(Date.now()),
      title: "Rocket notifications are on",
      body: "This is how Rocket's reminders will look on this device.",
      url: "settings/",
    },
    subscriptions ?? [],
  );
  return json({ sent });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const { action } = (await req.json().catch(() => ({}))) as {
    action?: string;
  };
  // The browser needs the public key to sign a device up; it's public by design.
  if (action === "key") return json({ publicKey: PUBLIC_KEY || null });
  if (!PUBLIC_KEY || !PRIVATE_KEY)
    return json({ error: "Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY." }, 500);
  webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);
  try {
    if (action === "test") return await test(req);
    return json(await run());
  } catch (error) {
    console.error(error);
    return json({ error: (error as Error).message }, 500);
  }
});
