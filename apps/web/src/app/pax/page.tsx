"use client";

import { termsFor } from "@rocket/core";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { TOUR_SHOW_PAX_EVENT } from "@/components/app-tour";
import { SignedIn, type CurrentUser } from "@/components/auth-provider";
import { Highlight } from "@/components/highlight";
import { HeartIcon, ReuseIcon } from "@/components/icons";
import { SourceChips } from "@/components/source-chips";
import {
  loadAllPax,
  loadNewPax,
  paxHref,
  type PaxEntry,
  shownRegions,
} from "@/lib/pax";
import { regionColors } from "@/lib/regions";
import { createClient } from "@/lib/supabase/client";
import { useLoad } from "@/lib/use-region";
import { CloseIcon } from "@/components/icons";

export default function PaxPage() {
  return <SignedIn>{(user) => <Pax user={user} />}</SignedIn>;
}

/** How many tiles show before "Show more". */
const PAGE = 60;

/**
 * Every PAX on the regions' rosters (and every Rocket account on none), in alphabetical order, searchable by name, as tiles with
 * their regions, posts and Qs; tap one for their profile. The From picker (which regions) is saved
 * to the account.
 */
function Pax({ user }: { user: CurrentUser }) {
  const terms = termsFor(user.language);
  const data = useLoad(loadAllPax, []);
  const [query, setQuery] = useState("");
  const [off, setOff] = useState(user.paxSourcesOff);
  // Only PAX who've signed up for Rocket; saved to the account like the From picker.
  const [onlyRocket, setOnlyRocket] = useState(user.paxRocketOnly);
  const [shown, setShown] = useState(PAGE);
  const colors = useMemo(
    () => regionColors(data.value?.regions ?? []),
    [data.value],
  );

  // Saved to the account, so the same regions are chosen next time.
  function choose(next: string[]) {
    setOff(next);
    setShown(PAGE);
    createClient()
      .auth.updateUser({ data: { pax_sources_off: next } })
      .then(() => {});
  }

  const words = useMemo(
    () => query.toLowerCase().split(/\s+/).filter(Boolean),
    [query],
  );
  // Whether any of an organization's regions (or any region at all) is chosen in From.
  const chosen = useMemo(() => {
    const on = (data.value?.regions ?? []).filter((r) => !off.includes(r.id));
    return (scope: PaxEntry["scope"]) =>
      on.some((r) => scope === "any" || r.language === scope);
  }, [data.value, off]);
  const results = useMemo(
    () =>
      (data.value?.pax ?? [])
        .map((p) => {
          // Only the chosen regions count, for badges and totals.
          const regions = p.regions.filter((r) => !off.includes(r.id));
          return {
            ...p,
            regions,
            posts: regions.reduce((n, r) => n + r.posts, 0),
            qs: regions.reduce((n, r) => n + r.qs, 0),
          };
        })
        .filter(
          (p) =>
            // An account on no roster with no region of its own shows under its organization's.
            (p.regions.length > 0 || (p.scope && chosen(p.scope))) &&
            (!onlyRocket || p.onRocket) &&
            words.every((w) => p.name.toLowerCase().includes(w)),
        ),
    [data.value, off, onlyRocket, words, chosen],
  );

  // The tile the tour opens: the first PAX (of all of them, not just those shown so far) with a
  // public workout and a public backblast to show, or else the first one.
  const featuredIndex = Math.max(
    0,
    results.findIndex((p) => p.workouts > 0 && p.backblasts > 0),
  );
  const featured = results[featuredIndex];
  // The tour asks for tiles down to that PAX so it can spotlight them, even before they've loaded.
  const [touring, setTouring] = useState(false);
  useEffect(() => {
    const show = () => setTouring(true);
    window.addEventListener(TOUR_SHOW_PAX_EVENT, show);
    return () => window.removeEventListener(TOUR_SHOW_PAX_EVENT, show);
  }, []);
  const listed = results.slice(
    0,
    touring ? Math.max(shown, featuredIndex + 1) : shown,
  );

  return (
    <section className="card">
      <header className="flex flex-col gap-1">
        <h1 className="card-title">PAX</h1>
        <p className="text-sm text-muted">
          Everyone on your regions&apos; rosters, plus anyone on Rocket who
          isn&apos;t on one yet, A to Z. Search by name, and tap one for their
          profile.
        </p>
      </header>
      <NewOnRocket user={user} />
      <div className="flex flex-col gap-3">
        <input
          type="search"
          data-tour="pax-search"
          aria-label="Search PAX by name"
          placeholder="Search by name…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(PAGE);
          }}
          className="input text-base"
        />
        {/* The region chips and the Rocket-only box, spotlit together in the tour. */}
        <div data-tour="pax-filters" className="flex flex-col gap-3">
          {data.value && data.value.regions.length > 0 && (
            <SourceChips
              chips={data.value.regions.map((r) => ({
                key: r.id,
                label: r.name,
                color: colors.get(r.id) ?? "var(--badge-region)",
              }))}
              off={off}
              onChange={choose}
            />
          )}
          <label className="flex items-center gap-2 self-start text-sm text-ink">
            <input
              type="checkbox"
              checked={onlyRocket}
              onChange={(e) => {
                const next = e.target.checked;
                setOnlyRocket(next);
                setShown(PAGE);
                createClient()
                  .auth.updateUser({ data: { pax_rocket_only: next } })
                  .then(() => {});
              }}
              className="size-4 accent-[var(--color-accent)]"
            />
            Only PAX on Rocket
          </label>
        </div>
      </div>

      {data.error ? (
        <p className="panel px-3 py-8 text-center text-accent">{data.error}</p>
      ) : !data.value ? (
        <p className="panel px-3 py-8 text-center text-muted">Loading…</p>
      ) : results.length === 0 ? (
        <p className="panel px-3 py-8 text-center text-muted">
          {query
            ? `No PAX match “${query}”.`
            : onlyRocket
              ? "No PAX on these rosters have signed up for Rocket yet."
              : "No PAX on these rosters yet."}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="px-1 text-xs text-muted">{results.length} PAX</p>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3">
            {listed.map((p) => (
              <li key={p.key} className="min-w-0">
                <Link
                  data-tour={p === featured ? "pax-tile" : undefined}
                  href={paxHref(p)}
                  className="panel flex h-full flex-col gap-1.5 p-2 transition-colors hover:border-accent/40 sm:gap-2 sm:p-3"
                >
                  <span className="text-sm font-medium break-words text-ink sm:text-base">
                    <Highlight text={p.name} words={words} />
                  </span>
                  <span className="flex flex-wrap gap-1">
                    {shownRegions(p).map((r) => (
                      <span
                        key={r.id}
                        className="max-w-full truncate rounded-full px-1.5 py-0.5 text-[0.6rem] font-bold tracking-wide sm:px-2 sm:text-[0.65rem]"
                        style={{
                          background: colors.get(r.id) ?? "var(--badge-region)",
                          color: "var(--badge-text)",
                        }}
                      >
                        {r.name}
                      </span>
                    ))}
                    {p.scope && p.regions.length === 0 && (
                      <span className="text-[0.6rem] text-muted sm:text-[0.65rem]">
                        {scopeLabel(p.scope)}
                      </span>
                    )}
                  </span>
                  <span className="mt-auto flex flex-col gap-1 pt-1 text-xs text-ink-soft">
                    <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                      {(
                        [
                          [p.posts, "posts"],
                          [p.qs, "Qs"],
                        ] as const
                      ).map(([value, label]) => (
                        <span key={label}>
                          <span className="mr-1 font-mono text-sm text-ink tabular-nums">
                            {value}
                          </span>
                          {label}
                        </span>
                      ))}
                    </span>
                    {/* Likes and reuses as on workout tiles: heart and reuse icons with the counts. */}
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span
                        className="inline-flex items-center gap-1.5"
                        title={`${p.likes} ${p.likes === 1 ? "like" : "likes"}`}
                      >
                        <span className="text-accent">
                          <HeartIcon filled={p.likes > 0} />
                        </span>
                        {p.likes}
                      </span>
                      <span
                        className="inline-flex items-center gap-1.5"
                        title={`${p.reuses} ${p.reuses === 1 ? terms.reuse.one : terms.reuse.many}`}
                      >
                        <span className="text-accent">
                          <ReuseIcon />
                        </span>
                        {p.reuses}
                      </span>
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {results.length > listed.length && (
            <button
              type="button"
              onClick={() => setShown(listed.length + PAGE)}
              className="link self-center py-2 text-sm"
            >
              Show more ({results.length - listed.length} left)
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** Where an account on no roster, with no region of its own, is listed. */
function scopeLabel(scope: NonNullable<PaxEntry["scope"]>): string {
  if (scope === "f3") return "All F3 regions";
  if (scope === "fia") return "All FiA regions";
  return "No region yet";
}

/**
 * A note at the top of the PAX page naming who has signed up for Rocket since it was last
 * dismissed (the last two weeks, the first time), each linking to their profile. Dismissing it is
 * saved to the account, and it comes back when someone else signs up.
 */
function NewOnRocket({ user }: { user: CurrentUser }) {
  const people = useLoad(
    () => loadNewPax(user.paxNewSeen, user.id),
    [user.id, user.paxNewSeen],
  );
  const [dismissed, setDismissed] = useState(false);
  const list = people.value ?? [];
  if (dismissed || !list.length) return null;

  function dismiss() {
    setDismissed(true);
    // The newest signup shown; anyone who joins after them brings the note back.
    const newest = list.reduce((a, p) => (p.joined > a ? p.joined : a), "");
    createClient()
      .auth.updateUser({ data: { pax_new_seen: newest } })
      .then(() => {});
  }

  return (
    <aside
      aria-label="New on Rocket"
      className="panel flex flex-col gap-2 border-accent/50 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-semibold text-ink">
          New on Rocket
          <span className="ml-2 text-sm font-normal text-muted">
            {list.length} signed up
          </span>
        </h2>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss"
          className="-m-1 rounded-full p-1 text-muted transition-colors hover:text-ink"
        >
          <CloseIcon />
        </button>
      </div>
      <ul className="flex flex-wrap gap-2">
        {list.map((p) => (
          <li key={p.id}>
            <Link
              href={`/pax/profile?name=${encodeURIComponent(p.name)}&org=${p.org ?? user.language}${p.region ? `&region=${encodeURIComponent(p.region)}` : ""}`}
              className="flex flex-col rounded-xl border border-line px-3 py-1.5 transition-colors hover:border-accent/60"
            >
              <span className="text-sm font-medium text-ink">{p.name}</span>
              {p.region && (
                <span className="text-xs text-muted">{p.region}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={dismiss}
        className="self-start rounded-full border border-line-strong px-4 py-1.5 text-sm font-medium text-ink transition hover:border-accent/60"
      >
        Got it
      </button>
    </aside>
  );
}
