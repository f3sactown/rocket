import {
  buildPaxGraph,
  paxNodeKey,
  type Language,
  type PaxDecision,
} from "@rocket/core";
import { asItems, listColumns, type ListItem } from "./backblast-list";
import { trending } from "./discover";
import {
  loadAllPaxStats,
  loadRegions,
  loadRoster,
  type Region,
} from "./regions";
import { createClient } from "./supabase/client";
import { loadWorkoutStats, type WorkoutStats } from "./workout-social";

/** A PAX's numbers in one region. */
export interface PaxRegion {
  id: string;
  name: string;
  posts: number;
  qs: number;
}

/**
 * One PAX: a name on one or more of an organization's regions' rosters, with their posts and Qs
 * in each. The same name in F3 and in FiA is two different PAX.
 */
export interface PaxEntry {
  /** Who they are: one of their roster names, as `paxNodeKey` (or "account:<id>" for an account on no roster). */
  key: string;
  /** Their names on the rosters, by region, as `paxNodeKey`s. */
  nodes: string[];
  /** Their Rocket accounts (usually one). */
  accountIds: string[];
  name: string;
  org: Language;
  regions: PaxRegion[];
  posts: number;
  qs: number;
  /** Likes and reuses across their public Rocket workouts (matched by account name). */
  likes: number;
  reuses: number;
  /** Whether they have a Rocket account (see `accountIds`). */
  onRocket: boolean;
  /** How many public workouts and backblasts they've written on Rocket. */
  workouts: number;
  backblasts: number;
  /**
   * For a Rocket account on no region's roster whose account names no region: the organization
   * whose regions it chose all of, or "any" for an account with neither. It's listed under every
   * region of that organization (or every region) instead of under one.
   */
  scope?: Language | "any";
}

/** An account's organization: its region's, or the one whose regions it chose all of. */
type AuthorOrg = {
  region_scope: Language | null;
  region: { language: Language } | null;
} | null;
function orgOf(author: AuthorOrg): Language | null {
  return author?.region?.language ?? author?.region_scope ?? null;
}

interface Social {
  likes: number;
  reuses: number;
  workouts: number;
  backblasts: number;
}
const NO_SOCIAL: Social = { likes: 0, reuses: 0, workouts: 0, backblasts: 0 };

/** Public workouts and backblasts counted, and likes and reuses added up, per author (account id). */
async function socialByAuthor(): Promise<Map<string, Social>> {
  const supabase = createClient();
  const rows: { id: string; author_id: string }[] = [];
  const size = 1000;
  for (let from = 0; from < size * 20; from += size) {
    const { data, error } = await supabase
      .from("workouts")
      .select("id, author_id")
      .eq("status", "published")
      .eq("visibility", "public")
      .range(from, from + size - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < size) break;
  }
  const [stats, backblasts] = await Promise.all([
    loadWorkoutStats(rows.map((r) => r.id)),
    supabase
      .from("backblasts")
      .select("author_id")
      .eq("status", "published")
      .eq("visibility", "public")
      .limit(10000),
  ]);
  const totals = new Map<string, Social>();
  const add = (author: string, change: (t: Social) => void) => {
    const t = totals.get(author) ?? { ...NO_SOCIAL };
    change(t);
    totals.set(author, t);
  };
  for (const row of rows) {
    const s = stats.get(row.id);
    add(row.author_id, (t) => {
      t.workouts++;
      t.likes += s?.likes ?? 0;
      t.reuses += s?.reuses ?? 0;
    });
  }
  for (const row of backblasts.data ?? [])
    add(row.author_id, (t) => t.backblasts++);
  return totals;
}

/** A Rocket account: its name, organization (if it has one) and region (if it chose one). */
interface Account {
  id: string;
  name: string;
  org: Language | null;
  regionId: string | null;
}

/** Every Rocket account with a name, to tell which roster names have signed up. */
async function loadAccounts(): Promise<Account[]> {
  const { data, error } = await createClient()
    .from("profiles")
    .select(
      "id, name, region_id, region_scope, region:regions!profiles_region_id_fkey(language)",
    )
    .limit(10000);
  if (error) throw new Error(error.message);
  return (
    (data ?? []) as unknown as ({
      id: string;
      name: string;
      region_id: string | null;
    } & NonNullable<AuthorOrg>)[]
  )
    .filter((p) => p.name?.trim())
    .map((p) => ({
      id: p.id,
      name: p.name.trim(),
      org: orgOf(p),
      regionId: p.region_id,
    }));
}

/** An admin's decision on two PAX (see `pax_merges`). */
export type PaxMerge = PaxDecision & { id: string; created_at: string };

export interface PaxData {
  regions: Region[];
  pax: PaxEntry[];
  /** PAX of the same name in two regions that no admin has said are or aren't the same person. */
  candidates: { a: PaxEntry; b: PaxEntry }[];
  merges: PaxMerge[];
  /** Each roster name as its roster writes it, by `paxNodeKey`. */
  nodeNames: Map<string, string>;
}

let cache: Promise<PaxData> | null = null;

/** Forgets the PAX loaded this visit, so they're grouped afresh (after an admin's change). */
export function resetPax() {
  cache = null;
}

async function loadMerges(): Promise<PaxMerge[]> {
  const { data, error } = await createClient()
    .from("pax_merges")
    .select("id, region_a, name_a, region_b, name_b, same, created_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((m) => ({
    id: m.id,
    regionA: m.region_a,
    nameA: m.name_a,
    regionB: m.region_b,
    nameB: m.name_b,
    same: m.same,
    created_at: m.created_at,
  }));
}

/**
 * Every PAX on every region's roster, with the regions that list them and their posts and Qs
 * there (from the nightly sync), plus every Rocket account that isn't on any roster (with no
 * posts or Qs). Who's who follows `buildPaxGraph`, within each organization (an F3 PAX is never a
 * FiA one), and the admins' merges. Loaded once per visit.
 */
export function loadAllPax(): Promise<PaxData> {
  cache ??= (async () => {
    const [regions, social, accountList, merges] = await Promise.all([
      loadRegions(),
      socialByAuthor().catch(() => new Map<string, Social>()),
      loadAccounts().catch(() => [] as Account[]),
      loadMerges().catch(() => [] as PaxMerge[]),
    ]);
    const listings = await Promise.all(
      regions.map(async (region) => {
        const [names, stats] = await Promise.all([
          loadRoster(region).catch(() => [] as string[]),
          loadAllPaxStats(region).catch(
            () => new Map<string, { posts: number; qs: number }>(),
          ),
        ]);
        return { region, names, stats };
      }),
    );

    const entries = new Map<string, PaxEntry>();
    const candidates: { a: string; b: string }[] = [];
    const nodeNames = new Map<string, string>();
    const newEntry = (key: string, name: string, org: Language): PaxEntry => ({
      key,
      nodes: [],
      accountIds: [],
      name,
      org,
      regions: [],
      posts: 0,
      qs: 0,
      likes: 0,
      reuses: 0,
      workouts: 0,
      backblasts: 0,
      onRocket: false,
    });
    for (const org of ["f3", "fia"] as Language[]) {
      const mine = listings.filter((l) => l.region.language === org);
      const graph = buildPaxGraph(
        mine.map((l) => l.region),
        mine.map((l) => ({ regionId: l.region.id, names: l.names })),
        merges,
      );
      for (const node of graph.nodes.values())
        nodeNames.set(node.key, node.name);
      for (const [node, group] of graph.groupOf) {
        const entry =
          entries.get(group) ??
          newEntry(group, graph.nodes.get(group)!.name, org);
        entry.nodes.push(node);
        entries.set(group, entry);
      }
      for (const { region, names, stats } of mine)
        for (const listed of names) {
          const node = graph.nodeOfListing.get(paxNodeKey(region.id, listed));
          const entry = node && entries.get(graph.groupOf.get(node)!);
          if (!entry) continue;
          // The sheet counts them under the name as listed there.
          const s = stats.get(listed.trim().toLowerCase()) ?? {
            posts: 0,
            qs: 0,
          };
          const here = entry.regions.find((r) => r.id === region.id);
          if (here) {
            here.posts += s.posts;
            here.qs += s.qs;
          } else entry.regions.push({ id: region.id, name: region.name, ...s });
          entry.posts += s.posts;
          entry.qs += s.qs;
        }
      candidates.push(
        ...graph.candidates.map(({ a, b }) => ({
          a: graph.groupOf.get(a)!,
          b: graph.groupOf.get(b)!,
        })),
      );
    }
    // A group is named after its name in the region where it posts the most.
    for (const entry of entries.values()) {
      const top = [...entry.regions].sort((a, b) => b.posts - a.posts)[0];
      const node = entry.nodes.find((n) => top && n.startsWith(`${top.id}:`));
      if (node) entry.name = displayName(entry, node, listings);
    }

    // Rocket accounts: their own region's PAX of that name, else the only PAX of that name in
    // their organization (either one, for an account with neither); else listed on their own.
    const withName = (name: string, orgs: Language[]) =>
      [...entries.values()].filter(
        (e) =>
          orgs.includes(e.org) &&
          e.nodes.some((n) => n.endsWith(`:${name.toLowerCase()}`)),
      );
    for (const account of accountList) {
      const orgs: Language[] = account.org ? [account.org] : ["f3", "fia"];
      let entry = [...entries.values()].find(
        (e) =>
          account.regionId &&
          e.nodes.includes(paxNodeKey(account.regionId, account.name)),
      );
      if (!entry) {
        const same = withName(account.name, orgs);
        if (same.length === 1) entry = same[0];
      }
      if (!entry) {
        const region = regions.find((r) => r.id === account.regionId);
        // With no organization, it's listed as F3.
        const org: Language = region?.language ?? account.org ?? "f3";
        entry = newEntry(`account:${account.id}`, account.name, org);
        if (region)
          entry.regions.push({
            id: region.id,
            name: region.name,
            posts: 0,
            qs: 0,
          });
        else entry.scope = account.org ?? "any";
        entries.set(entry.key, entry);
      }
      entry.accountIds.push(account.id);
      entry.onRocket = true;
      const own = social.get(account.id) ?? NO_SOCIAL;
      entry.likes += own.likes;
      entry.reuses += own.reuses;
      entry.workouts += own.workouts;
      entry.backblasts += own.backblasts;
    }

    const pax = [...entries.values()].sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
        a.org.localeCompare(b.org),
    );
    return {
      regions,
      pax,
      candidates: candidates
        .map(({ a, b }) => ({ a: entries.get(a)!, b: entries.get(b)! }))
        .filter(({ a, b }) => a && b),
      merges,
      nodeNames,
    };
  })().catch((error) => {
    cache = null;
    throw error;
  });
  return cache;
}

/** A PAX's name as their roster in that region writes it (a node key holds it in lower case). */
function displayName(
  entry: PaxEntry,
  node: string,
  listings: { region: Region; names: string[] }[],
): string {
  const [regionId, ...rest] = node.split(":");
  const lower = rest.join(":");
  const listed = listings
    .find((l) => l.region.id === regionId)
    ?.names.find((n) => n.trim().toLowerCase() === lower);
  return listed?.trim() ?? entry.name;
}

/**
 * The PAX a link names: by `key` or Rocket `account`, else by name and organization, preferring the one in the
 * given region (its id or name) and then one with a Rocket account.
 */
export function findPax(
  data: PaxData,
  {
    key,
    account,
    name,
    org,
    region,
  }: {
    key?: string | null;
    /** A Rocket account's ID. */
    account?: string | null;
    name?: string | null;
    org: Language;
    region?: string | null;
  },
): PaxEntry | undefined {
  if (key) {
    const byKey = data.pax.find((p) => p.key === key || p.nodes.includes(key));
    if (byKey) return byKey;
  }
  if (account) {
    const byAccount = data.pax.find((p) => p.accountIds.includes(account));
    if (byAccount) return byAccount;
  }
  const lower = name?.trim().toLowerCase();
  if (!lower) return undefined;
  const same = data.pax.filter(
    (p) =>
      p.org === org &&
      (p.name.toLowerCase() === lower ||
        p.nodes.some((n) => n.endsWith(`:${lower}`))),
  );
  const r = data.regions.find(
    (x) => x.id === region || x.name.toLowerCase() === region?.toLowerCase(),
  );
  return (
    (r && same.find((p) => p.nodes.includes(paxNodeKey(r.id, lower)))) ??
    (r && same.find((p) => p.regions.some((x) => x.id === r.id))) ??
    same.find((p) => p.onRocket) ??
    same[0]
  );
}

/**
 * The regions to show a PAX under: the ones they've posted in (a name on a roster with no posts
 * there isn't shown), or all of them when they haven't posted anywhere yet.
 */
export function shownRegions(p: Pick<PaxEntry, "regions">): PaxRegion[] {
  const posted = p.regions.filter((r) => r.posts > 0);
  return posted.length ? posted : p.regions;
}

/** The link to a PAX's profile. */
export function paxHref(p: Pick<PaxEntry, "key" | "name" | "org">): string {
  return `/pax/profile?key=${encodeURIComponent(p.key)}&name=${encodeURIComponent(p.name)}&org=${p.org}`;
}

/** How many of a PAX's public workouts and backblasts their profile lists. */
const PROFILE_LIMIT = 200;

/**
 * A PAX's public workouts and backblasts on Rocket, from their Rocket accounts: all of them,
 * newest first, and the workouts getting the most attention lately. Archiving doesn't hide
 * anything here; making it private does.
 */
export async function loadPaxWorkouts(ids: string[]): Promise<{
  hasAccount: boolean;
  workouts: ListItem[];
  trending: ListItem[];
  backblasts: ListItem[];
  stats: Map<string, WorkoutStats>;
}> {
  const supabase = createClient();
  if (!ids.length)
    return {
      hasAccount: false,
      workouts: [],
      trending: [],
      backblasts: [],
      stats: new Map(),
    };
  const publicOf = (kind: "workout" | "backblast") =>
    supabase
      .from(kind === "workout" ? "workouts" : "backblasts")
      .select(listColumns(kind))
      .in("author_id", ids)
      .eq("status", "published")
      .eq("visibility", "public")
      .order("date", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(PROFILE_LIMIT);
  const [w, b] = await Promise.all([
    publicOf("workout"),
    publicOf("backblast"),
  ]);
  if (w.error) throw new Error(w.error.message);
  if (b.error) throw new Error(b.error.message);
  const workouts = asItems("workout", w.data);
  const stats = await loadWorkoutStats(workouts.map((x) => x.id));
  return {
    hasAccount: true,
    workouts,
    trending: trending(workouts, stats).slice(0, 10),
    backblasts: asItems("backblast", b.data),
    stats,
  };
}

/** Someone who signed up for Rocket, for the PAX page's "New on Rocket" note. */
export interface NewPax {
  id: string;
  name: string;
  /** Their organization, if their account has a region (or all of one organization's). */
  org: Language | null;
  region: string | null;
  joined: string;
}

/** How far back "new on Rocket" reaches for someone who has never dismissed the note. */
const NEW_PAX_DAYS = 14;

/**
 * Accounts created after `since` (or in the last two weeks, when it's null), newest first,
 * leaving out the viewer's own.
 */
export async function loadNewPax(
  since: string | null,
  userId: string,
): Promise<NewPax[]> {
  const from =
    since ?? new Date(Date.now() - NEW_PAX_DAYS * 86_400_000).toISOString();
  const { data, error } = await createClient()
    .from("profiles")
    .select(
      "id, name, created_at, region_scope, region:regions!profiles_region_id_fkey(language, name)",
    )
    .gt("created_at", from)
    .neq("id", userId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return (
    (data ?? []) as unknown as {
      id: string;
      name: string;
      created_at: string;
      region_scope: Language | null;
      region: { language: Language; name: string } | null;
    }[]
  )
    .filter((p) => p.name.trim())
    .map((p) => ({
      id: p.id,
      name: p.name.trim(),
      org: orgOf(p),
      region: p.region?.name ?? null,
      joined: p.created_at,
    }))
    .sort((a, b) => b.joined.localeCompare(a.joined));
}
