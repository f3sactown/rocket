"use client";

import { useConnection } from "@/lib/connection";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { loadLists, type ItemKind, type ListItem } from "@/lib/backblast-list";
import type { CurrentUser } from "./auth-provider";
import { BackblastList } from "./backblast-list";
import {
  LocalDraftList,
  useOnDraftsSent,
  useOnListsChanged,
} from "./local-drafts";
import { PlusIcon, SparkleIcon } from "./icons";

const WORDS = {
  workout: {
    title: "Workouts",
    empty: "No workouts yet.",
    plural: "workouts",
    newHref: "/workouts/new",
    newLabel: "New workout",
  },
  backblast: {
    title: "Backblasts",
    empty: "No backblasts yet.",
    plural: "backblasts",
    newHref: "/backblasts/new",
    newLabel: "New backblast",
  },
};

/**
 * A list page for workouts or backblasts: your drafts, then everyone's finished ones, newest
 * first, leaving out what you've archived.
 */
export function ItemDashboard({
  user,
  kind,
}: {
  user: CurrentUser;
  kind: ItemKind;
}) {
  const words = WORDS[kind];
  const [lists, setLists] = useState<{
    drafts: ListItem[];
    published: ListItem[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { offline } = useConnection();

  // Bumped when drafts kept on the phone reach Rocket, to show them here.
  const [reloads, setReloads] = useState(0);
  useOnDraftsSent(useCallback(() => setReloads((n) => n + 1), []));
  useOnListsChanged(useCallback(() => setReloads((n) => n + 1), []));
  useEffect(() => {
    loadLists(kind, user.id).then(setLists, (e: Error) => setError(e.message));
  }, [user.id, kind, reloads]);

  return (
    <section className="card">
      <header className="flex items-start justify-between gap-4">
        <h1 className="card-title">{words.title}</h1>
      </header>

      <LocalDraftList kind={kind} />
      {offline && !error && (
        // Offline: what's on the phone is the most recent; the rest needs a connection.
        <p className="rounded-xl border border-line px-3 py-2 text-sm text-ink-soft">
          Offline: your most recent {words.plural} on this phone. The rest show
          when the connection&apos;s back.
        </p>
      )}
      {error ? (
        <p className="panel px-3 py-8 text-center text-accent">
          {offline
            ? `Your ${words.plural} aren't on this phone yet: they're kept as soon as Rocket opens with a connection.`
            : error}
        </p>
      ) : !lists ? (
        <p className="panel px-3 py-8 text-center text-muted">Loading…</p>
      ) : (
        <BackblastList
          user={user}
          groups={[
            { title: "Your drafts", items: lists.drafts },
            // Finished workouts with no date wait here until they're scheduled.
            ...(kind === "workout"
              ? [
                  {
                    title: "Saved for later",
                    items: lists.published.filter((item) => !item.date),
                  },
                ]
              : []),
            {
              // Headed when saved ones sit above, so the two don't run together.
              title:
                kind === "workout" && lists.published.some((item) => !item.date)
                  ? "Scheduled"
                  : undefined,
              items:
                kind === "workout"
                  ? lists.published.filter((item) => !!item.date)
                  : lists.published,
              empty: words.empty,
            },
          ]}
        />
      )}

      <Link href={words.newHref} className="btn w-full">
        <PlusIcon />
        {words.newLabel}
      </Link>
      {kind === "workout" && (
        <Link
          href="/workouts/generate"
          className="link -mt-2 inline-flex items-center gap-1.5 self-center text-sm"
        >
          <SparkleIcon />
          Or generate one from the Exicon
        </Link>
      )}
    </section>
  );
}
