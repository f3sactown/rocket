"use client";

import { termsFor, LANGUAGES, type Language } from "@rocket/core";
import Link from "next/link";
import { ShareLinkButton } from "@/components/share-link-button";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { NotInDatabase, useNameOnRoster } from "@/components/name-check";
import { SignedIn, type CurrentUser } from "@/components/auth-provider";
import { WorkoutCards } from "@/components/workout-card";
import {
  findPax,
  loadAllPax,
  loadPaxWorkouts,
  paxHref,
  shownRegions,
} from "@/lib/pax";
import { regionColors } from "@/lib/regions";
import { useLoad } from "@/lib/use-region";
import type { ListItem } from "@/lib/backblast-list";
import type { WorkoutStats } from "@/lib/workout-social";
import { ScrollRow } from "@/components/scroll-row";

export default function PaxProfilePage() {
  return (
    <SignedIn>
      {(user) => (
        <Suspense fallback={<div className="card h-96 animate-pulse" />}>
          <PaxProfile user={user} />
        </Suspense>
      )}
    </SignedIn>
  );
}

/**
 * One PAX: their regions with posts and Qs in each, and, from the Rocket account with the same
 * name, the public workouts trending lately and all their public workouts and backblasts.
 */
function PaxProfile({ user }: { user: CurrentUser }) {
  const terms = termsFor(user.language);
  const params = useSearchParams();
  // The same name in F3 and FiA is two different PAX.
  const org: Language = params.get("org") === "fia" ? "fia" : "f3";
  const all = useLoad(loadAllPax, []);
  const entry =
    all.value &&
    findPax(all.value, {
      key: params.get("key"),
      account: params.get("account"),
      name: params.get("name"),
      org,
      region: params.get("region"),
    });
  const name = entry?.name ?? params.get("name") ?? "";
  const accounts = entry?.accountIds.join(",") ?? "";
  const workouts = useLoad(
    all.value
      ? () => loadPaxWorkouts(accounts ? accounts.split(",") : [])
      : null,
    [accounts, !!all.value],
  );
  const [statsOverride, setStatsOverride] = useState<Map<string, WorkoutStats>>(
    new Map(),
  );
  const colors = useMemo(
    () => regionColors(all.value?.regions ?? []),
    [all.value],
  );
  const stats = useMemo(
    () => new Map([...(workouts.value?.stats ?? []), ...statsOverride]),
    [workouts.value, statsOverride],
  );
  const onStatsChange = (id: string, next: WorkoutStats) =>
    setStatsOverride((m) => new Map(m).set(id, next));

  // Your own, while your name isn't in your region's database (or, with no region of your own, in
  // any): how to get into it, instead of an empty profile or a namesake's from another region.
  const { region, onRoster } = useNameOnRoster(user);
  const yours =
    params.get("account") === user.id || entry?.accountIds.includes(user.id);
  const listed = region
    ? onRoster !== false ||
      entry?.nodes.some((node) => node.startsWith(`${region.id}:`))
    : region === undefined ||
      !!entry?.nodes.length ||
      // In several regions, so it isn't known which is theirs; still in the database.
      all.value?.pax.some(
        (p) =>
          p.org === org &&
          p.nodes.some((n) => n.endsWith(`:${user.name.trim().toLowerCase()}`)),
      ) ||
      // No rosters at all: they didn't load.
      !all.value?.nodeNames.size;
  if (all.value && yours && !listed)
    return <NotInDatabase user={user} region={region} />;

  return (
    <article className="card">
      <Link href="/pax" className="link -mb-2 self-start text-sm">
        ← PAX
      </Link>
      <header
        data-tour="profile-header"
        className="flex items-start justify-between gap-4"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="card-title break-words">{name || "PAX"}</h1>
          {name && (
            <p className="text-sm text-muted">
              {LANGUAGES.find((l) => l.value === org)?.label}
            </p>
          )}
        </div>
        {/* Whether this PAX has a Rocket account (one of that name in their organization). */}
        {workouts.value &&
          (workouts.value.hasAccount ? (
            <span
              className="status mt-2 shrink-0"
              title={`${name} has a Rocket account`}
            >
              On Rocket
            </span>
          ) : (
            <span
              className="mt-2 inline-flex shrink-0 items-center gap-2 text-sm text-muted before:size-2 before:rounded-full before:border before:border-line-strong before:content-['']"
              title={`No Rocket account named ${name} yet`}
            >
              Not on Rocket yet
            </span>
          ))}
      </header>

      {all.value && !entry && (
        <p className="panel px-3 py-6 text-center text-muted">
          {name
            ? `${name} isn’t on any ${LANGUAGES.find((l) => l.value === org)?.label} region’s roster.`
            : "No PAX chosen."}
        </p>
      )}
      {entry && (
        <div className="flex flex-col gap-3">
          <div data-tour="profile-stats" className="grid grid-cols-4 gap-2">
            {[
              ["Posts", entry.posts],
              ["Qs", entry.qs],
              ["Likes", entry.likes],
              [terms.reuse.manyTitle, entry.reuses],
            ].map(([label, value]) => (
              <div
                key={label}
                className="flex min-w-0 flex-col items-center gap-0.5 rounded-2xl border py-3"
                style={{ borderColor: "var(--accent)" }}
              >
                <span className="font-mono text-2xl text-ink tabular-nums">
                  {value}
                </span>
                <span className="text-xs text-ink-soft">{label}</span>
              </div>
            ))}
          </div>
          {/* Each region as a mini tile in its chip color, with the posts and Qs there. */}
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {shownRegions(entry).map((r) => (
              <li
                key={r.id}
                className="flex min-w-0 flex-col gap-1 rounded-xl px-2.5 py-2"
                style={{
                  background: colors.get(r.id) ?? "var(--badge-region)",
                  color: "var(--badge-text)",
                }}
              >
                <span className="line-clamp-2 text-xs font-bold tracking-wide break-words">
                  {r.name}
                </span>
                <span className="mt-auto flex gap-2 text-xs">
                  <span>
                    <span className="font-mono text-sm font-semibold tabular-nums">
                      {r.posts}
                    </span>{" "}
                    posts
                  </span>
                  <span>
                    <span className="font-mono text-sm font-semibold tabular-nums">
                      {r.qs}
                    </span>{" "}
                    Qs
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {workouts.error ? (
        <p className="text-sm text-accent">{workouts.error}</p>
      ) : !workouts.value ? (
        name && (
          <p className="panel px-3 py-8 text-center text-muted">Loading…</p>
        )
      ) : !workouts.value.hasAccount ? (
        <p className="text-sm text-muted">
          {name} doesn&apos;t have workouts or backblasts on Rocket yet.
        </p>
      ) : (
        <>
          <Group title="Trending workouts">
            {workouts.value.trending.length ? (
              <WorkoutCards
                tiles
                workouts={workouts.value.trending}
                stats={stats}
                userId={user.id}
                onStatsChange={onStatsChange}
              />
            ) : (
              <p className="text-sm text-muted">Nothing trending lately.</p>
            )}
          </Group>
          <Group
            title="All workouts"
            count={workouts.value.workouts.length}
            href={`/pax/list?kind=workouts&${entry ? paxHref(entry).split("?")[1] : `name=${encodeURIComponent(name)}&org=${org}`}`}
          >
            {workouts.value.workouts.length ? (
              <WorkoutCards
                tiles
                workouts={workouts.value.workouts}
                stats={stats}
                userId={user.id}
                onStatsChange={onStatsChange}
              />
            ) : (
              <p className="text-sm text-muted">No public workouts yet.</p>
            )}
          </Group>
          <Group
            title="All backblasts"
            count={workouts.value.backblasts.length}
            href={`/pax/list?kind=backblasts&${entry ? paxHref(entry).split("?")[1] : `name=${encodeURIComponent(name)}&org=${org}`}`}
          >
            {workouts.value.backblasts.length ? (
              <BackblastTiles backblasts={workouts.value.backblasts} />
            ) : (
              <p className="text-sm text-muted">No public backblasts yet.</p>
            )}
          </Group>
        </>
      )}
      {/* This profile's link, for sending to another PAX (they open it once signed in). */}
      {entry && (
        <div className="flex justify-center">
          <ShareLinkButton
            path={paxHref(entry).replace("/pax/profile?", "/pax/profile/?")}
          />
        </div>
      )}
    </article>
  );
}

/** Public backblasts as a row of tiles that scrolls sideways, like the workout tiles. */
function BackblastTiles({ backblasts }: { backblasts: ListItem[] }) {
  return (
    <ScrollRow className="scroll-row -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 sm:-mx-8 sm:scroll-px-8 sm:px-8">
      {backblasts.map((b) => (
        <li key={b.id} className="w-40 shrink-0 snap-start sm:w-48">
          <Link
            href={`/backblast?id=${b.id}`}
            className="panel flex h-full flex-col gap-2 p-3 transition-colors hover:border-accent/40"
          >
            <span className="line-clamp-2 font-medium break-words text-ink">
              {b.title || "Untitled backblast"}
            </span>
            <span className="mt-auto flex flex-col gap-0.5 text-xs">
              <span className="truncate text-ink-soft">{b.ao}</span>
              <span className="font-mono text-muted">{b.date}</span>
            </span>
          </Link>
        </li>
      ))}
    </ScrollRow>
  );
}

function Group({
  title,
  count,
  href,
  children,
}: {
  title: string;
  count?: number;
  /** The full list, opened by "See all" (when there's anything in it). */
  href?: string;
  children: React.ReactNode;
}) {
  return (
    <div data-tour="profile-section" className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between px-1">
        <h2 className="text-lg font-semibold tracking-tight text-ink">
          {title}
          {count ? (
            <span className="ml-2 text-sm font-normal text-muted">{count}</span>
          ) : null}
        </h2>
        {href && !!count && (
          <Link href={href} className="link text-sm">
            See all →
          </Link>
        )}
      </div>
      {children}
    </div>
  );
}
