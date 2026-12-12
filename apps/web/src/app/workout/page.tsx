"use client";

import {
  AuthorLink,
  AUTHOR_ORG_COLUMNS,
  orgOf,
  regionOf,
  TitleMeta,
} from "@/components/author-link";
import { isOffline } from "@/lib/connection";
import { readPocket } from "@/lib/pocket";
import { Loading, NotFound } from "@/components/not-found";
import { BackblastNotYet } from "@/components/backblast-not-yet";

import {
  formatBackblast,
  formatDate,
  termsFor,
  workoutLinkText,
  type Language,
  type Workout,
} from "@rocket/core";
import Link from "next/link";
import { WorkoutWeather } from "@/components/workout-weather";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { SignedIn, type CurrentUser } from "@/components/auth-provider";
import { CopyButton } from "@/components/copy-button";
import { ProtectedText } from "@/components/protected-text";
import {
  ArchiveIcon,
  ArrowIcon,
  CopyIcon,
  PencilIcon,
  PlayIcon,
  TrashIcon,
} from "@/components/icons";
import { ShareButton } from "@/components/share-button";
import { ShareLinkButton } from "@/components/share-link-button";
import { VisibilitySwitch } from "@/components/visibility-switch";
import { VisibilityNotice } from "@/components/notice-dialog";
import { WorkoutStatsBar } from "@/components/workout-stats";
import {
  loadWorkoutStats,
  NO_STATS,
  setVisibility,
  type WorkoutStats,
} from "@/lib/workout-social";
import {
  fromWorkoutRow,
  loadWorkoutNotes,
  workoutById,
  type WorkoutRow,
} from "@/lib/backblast";
import {
  archive,
  deleteItem,
  unarchive,
  isListed,
  isUpcoming,
} from "@/lib/backblast-list";
import { createClient } from "@/lib/supabase/client";

// A query parameter instead of /workouts/[id], because a static site can't serve dynamic paths.
export default function WorkoutPage() {
  return (
    <Suspense fallback={<div className="card h-96 animate-pulse" />}>
      <SignedIn>{(user) => <WorkoutDetail user={user} />}</SignedIn>
    </Suspense>
  );
}

/** The original author's name and, when they have one, their region: "Tinman · F3 SacTown". */
function originalAuthor(
  author: { name: string; region?: { name: string } | null } | null | undefined,
): string {
  if (!author) return "a former member";
  return author.region?.name
    ? `${author.name} · ${author.region.name}`
    : author.name;
}

/** A finished workout, with a button to write its backblast. */
function WorkoutDetail({ user }: { user: CurrentUser }) {
  const router = useRouter();
  const id = useSearchParams().get("id");
  const [result, setResult] = useState<{
    workout: Workout | null;
    authorId?: string;
    authorName?: string;
    authorOrg?: Language;
    authorRegion?: string | null;
    originalAuthor?: {
      name: string;
      region_scope?: string | null;
      region?: { name: string; language: string } | null;
    };
    /** Who wrote the first workout in a chain of reuses, when that's someone else. */
    originalAuthorName?: string;
    status?: string;
    error?: string;
  } | null>(null);
  // The Q's private notes, readable only by the workout's author.
  const [notes, setNotes] = useState("");
  // Backblasts written from this workout: yours, and others' finished ones you can read.
  const [backblasts, setBackblasts] = useState<
    {
      id: string;
      title: string;
      status: string;
      date: string | null;
      author_id?: string;
    }[]
  >([]);
  const [archived, setArchived] = useState<boolean | null>(null);
  const [stats, setStats] = useState<WorkoutStats>(NO_STATS);
  const [visibility, setVisibilityState] = useState<"public" | "private">(
    "public",
  );

  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    const supabase = createClient();
    // By its link: a public workout dated after today opens here though it isn't listed yet.
    workoutById<WorkoutRow & { author?: { name: string } | null }>(
      id,
      `*, author:profiles!workouts_author_id_fkey(name, ${AUTHOR_ORG_COLUMNS}), original_author:profiles!workouts_original_author_id_fkey(name, region_scope, region:regions!profiles_region_id_fkey(name, language))`,
    ).then(({ data, error }) => {
      if (data?.author_id === user.id) loadWorkoutNotes(data.id).then(setNotes);
      if (data) setVisibilityState(data.visibility ?? "public");
      setResult({
        workout: data && fromWorkoutRow(data),
        authorId: data?.author_id,
        authorName: (data as { author?: { name: string } } | null)?.author
          ?.name,
        authorOrg: orgOf(
          (data as { author?: Parameters<typeof orgOf>[0] } | null)?.author,
        ),
        authorRegion: regionOf(
          (data as { author?: Parameters<typeof regionOf>[0] } | null)?.author,
        ),
        originalAuthor:
          data?.original_author_id && data.original_author_id !== data.author_id
            ? ((
                data as {
                  original_author?: {
                    name: string;
                    region_scope?: string | null;
                    region?: { name: string; language: string } | null;
                  } | null;
                }
              ).original_author ?? undefined)
            : undefined,
        originalAuthorName:
          data?.original_author_id && data.original_author_id !== data.author_id
            ? originalAuthor(
                (
                  data as {
                    original_author?: {
                      name: string;
                      region?: { name: string } | null;
                    } | null;
                  }
                ).original_author,
              )
            : undefined,
        status: data?.status,
        error: error?.message,
      });
    });
    if (isOffline())
      // Offline: its backblast, if it's among yours on the phone.
      void readPocket().then((pocket) =>
        setBackblasts(
          (pocket?.backblasts ?? [])
            .filter((b) => b.workout_id === id)
            .map(({ id, title, status, date }) => ({
              id,
              title,
              status,
              date,
            })),
        ),
      );
    else
      // Yours from this workout (drafts too), and the finished ones others can read.
      supabase
        .from("backblasts")
        .select("id, title, status, date, author_id")
        .eq("workout_id", id)
        .or(`author_id.eq.${user.id},status.eq.published`)
        .then(({ data }) => setBackblasts(data ?? []));
    loadWorkoutStats([id]).then(
      (all) => setStats(all.get(id) ?? NO_STATS),
      () => {},
    );
    supabase
      .from("workout_archives")
      .select("workout_id")
      .eq("workout_id", id)
      .then(({ data }) => setArchived((data ?? []).length > 0));
  }, [id, user.id]);

  async function toggleArchive() {
    setActionError(null);
    try {
      await (archived ? unarchive(id!, "workout") : archive(id!, "workout"));
      setArchived(!archived);
    } catch (error) {
      setActionError((error as Error).message);
    }
  }

  if (id && !result) return <Loading />;
  if (!result?.workout)
    return <NotFound what="workout" error={result?.error} />;

  const { workout } = result;
  const mine = result.authorId === user.id;
  // What's copied and shared leaves out the Q's notes; the page shows them in place for the Q.
  // Like a shared backblast, it ends (a few lines down, not shown on screen) with this workout's
  // link asking PAX to like and reuse it: when that's on in Settings and the workout is public.
  const shareable = result.status === "published" && visibility === "public";
  const closing =
    user.shareWorkoutLink && shareable
      ? workoutLinkText(
          `${window.location.origin}${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/workout/?id=${id}`,
          user.language,
        )
      : null;
  const text = [formatBackblast(workout, user.language), closing]
    .filter(Boolean)
    .join("\n\n\n\n");
  const shown = formatBackblast({ ...workout, notes }, user.language);
  return (
    <article className="card">
      <h1 className="card-title">{workout.title}</h1>
      {/* Who wrote it and their region on the left; the AO and date on the right. */}
      <TitleMeta
        author={
          result.authorName
            ? {
                name: result.authorName,
                org: result.authorOrg ?? user.language,
                region: result.authorRegion,
              }
            : null
        }
        ao={workout.ao}
        date={formatDate(workout.date)}
      >
        {result.originalAuthorName && (
          <span className="mt-1 text-ink-soft">
            Originally by{" "}
            {result.originalAuthor ? (
              <AuthorLink
                name={result.originalAuthor.name}
                org={orgOf(result.originalAuthor) ?? user.language}
                region={regionOf(result.originalAuthor)}
                className="font-medium text-ink underline decoration-accent/70 decoration-2 underline-offset-4 hover:decoration-accent"
              />
            ) : (
              <span className="font-medium text-ink">
                {result.originalAuthorName}
              </span>
            )}
            {result.originalAuthor && regionOf(result.originalAuthor) && (
              <span className="text-muted">
                {" "}
                · {regionOf(result.originalAuthor)}
              </span>
            )}
          </span>
        )}
      </TitleMeta>
      {/* The weather there, its credit below it. */}
      <WorkoutWeather workout={workout} className="-mt-2" />
      <div className="-mt-2 flex flex-wrap items-center justify-between gap-3">
        <WorkoutStatsBar
          workoutId={id!}
          stats={stats}
          // You can like someone else's public workout, not your own.
          // Likes open once it has ended on its day, when it's listed for everyone.
          canLike={
            !mine &&
            result.status === "published" &&
            isListed(workout.date, workout.time)
          }
          onChange={setStats}
        />
        {mine && result.status === "published" && (
          <VisibilitySwitch
            value={visibility}
            onChange={async (next) => {
              const before = visibility;
              setVisibilityState(next);
              setActionError(null);
              try {
                await setVisibility(id!, next);
              } catch (error) {
                setVisibilityState(before);
                setActionError((error as Error).message);
              }
            }}
          />
        )}
      </div>
      {mine && result.status === "published" && (
        <VisibilityNotice kind="workout" noticesOff={user.noticesOff} />
      )}

      <ProtectedText
        copyText={text}
        className="panel overflow-x-auto font-mono text-sm leading-relaxed whitespace-pre-wrap text-ink-soft"
      >
        {shown}
      </ProtectedText>

      <div data-tour="workout-share" className="flex flex-col gap-3">
        <Link href={`/workout/run?id=${id}`} className="btn w-full">
          <PlayIcon />
          Run workout
        </Link>
        <div className="grid grid-cols-2 gap-3">
          <CopyButton text={text} />
          <ShareButton title={workout.title} text={text} />
        </div>
      </div>
      <div
        className={`-mt-2 grid gap-3 ${mine ? "grid-cols-2" : "grid-cols-1"}`}
      >
        {mine && (
          <Link href={`/workouts/edit?id=${id}`} className="btn w-full">
            <PencilIcon />
            Edit
          </Link>
        )}
        {/* Starts a new workout with this one's sections, for running it again. */}
        <Link href={`/workouts/new?from=${id}`} className="btn w-full">
          <CopyIcon />
          {termsFor(user.language).reuse.title}
        </Link>
      </div>
      <div className="-mt-1 flex flex-wrap justify-center gap-x-6 gap-y-2">
        <ShareLinkButton
          path={`/workout/?id=${id}`}
          blocked={
            result.status !== "published"
              ? "Finish it to share a link"
              : visibility === "private"
                ? "Make it public to share a link"
                : undefined
          }
        />
        {archived !== null && (
          <button
            type="button"
            onClick={toggleArchive}
            className="link inline-flex items-center gap-1.5 hover:text-ink"
          >
            <ArchiveIcon className="size-4" />
            {archived ? "Unarchive" : "Archive"}
          </button>
        )}
        {mine && (
          <button
            type="button"
            onClick={async () => {
              if (
                !confirm(
                  "Delete this workout? Backblasts made from it are kept. This can't be undone.",
                )
              )
                return;
              setActionError(null);
              try {
                await deleteItem(id!, "workout");
                router.push("/workouts");
              } catch (error) {
                setActionError((error as Error).message);
              }
            }}
            className="link inline-flex items-center gap-1.5 hover:text-accent"
          >
            <TrashIcon />
            Delete
          </button>
        )}
      </div>
      {actionError && <p className="text-sm text-accent">{actionError}</p>}

      {/* Only the workout's Q writes its backblast. */}
      {mine &&
        (() => {
          // One backblast per workout: open yours if you've started it.
          const existing = backblasts.find(
            (b) => !b.author_id || b.author_id === user.id,
          );
          // Saved for later: scheduled first, with a date (its backblast comes after).
          if (!existing && !workout.date)
            return (
              <div className="flex flex-col gap-1.5">
                <Link href={`/workouts/edit?id=${id}`} className="btn w-full">
                  <PencilIcon />
                  Schedule
                </Link>
                <p className="text-center text-sm text-muted">
                  Saved for later. Give it an AO, date and time to schedule it;
                  only you see it until then.
                </p>
              </div>
            );
          if (!existing && isUpcoming(workout.date))
            return <BackblastNotYet date={workout.date!} />;
          const href = !existing
            ? `/backblasts/new?workout=${id}`
            : existing.status === "draft"
              ? `/backblasts/edit?id=${existing.id}`
              : `/backblast?id=${existing.id}`;
          return (
            <Link
              href={href}
              data-tour={existing ? undefined : "create-backblast"}
              className="btn w-full"
            >
              <ArrowIcon />
              {!existing
                ? "Create backblast"
                : existing.status === "draft"
                  ? "Continue your backblast"
                  : "Open your backblast"}
            </Link>
          );
        })()}
      {/* Someone else's workout: its backblast, once they've finished it. */}
      {!mine &&
        (() => {
          const theirs = backblasts.find(
            (b) => b.status === "published" && b.author_id !== user.id,
          );
          return (
            theirs && (
              <Link href={`/backblast?id=${theirs.id}`} className="btn w-full">
                <ArrowIcon />
                Read backblast
              </Link>
            )
          );
        })()}
    </article>
  );
}
