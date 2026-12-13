/** Lower case letters and digits only, so "F3 Dry Creek" and "f3-drycreek" compare equal. */
function squash(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** A region name with and without its organization prefix ("F3 DryCreek" → "drycreek"). */
function regionKeys(name: string): string[] {
  const full = squash(name);
  const bare = full.replace(/^(f3|fia)/, "");
  return bare && bare !== full ? [full, bare] : [full];
}

/** "(DR)" marks a PAX who has moved Down Range; it's the same PAX as the name without it. */
const DOWN_RANGE = new Set(["dr", "downrange"]);

/**
 * The PAX a roster name stands for: a name like "Baby Shark (Dry Creek)" is how a region lists a
 * visitor from another region, so when the part in parentheses names one of `regionNames` (with
 * or without the organization prefix, ignoring spaces, punctuation and case) it's the same PAX as
 * "Baby Shark". Likewise "Atlas (DR)" (Down Range) is "Atlas". Any other name is returned as it
 * is, trimmed. Pass only one organization's regions, and merge only within that organization, so
 * an F3 PAX is never matched with a FiA one.
 */
export function paxBaseName(name: string, regionNames: string[]): string {
  const trimmed = name.trim();
  const match = trimmed.match(/^(.*\S)\s*\(([^()]+)\)$/);
  if (!match) return trimmed;
  if (DOWN_RANGE.has(squash(match[2]))) return match[1].trim();
  const suffix = regionKeys(match[2]);
  const known = new Set(regionNames.flatMap(regionKeys));
  return suffix.some((k) => known.has(k)) ? match[1].trim() : trimmed;
}

/** A PAX in one region: the region and their name there, as `${regionId}:${name in lower case}`. */
export function paxNodeKey(regionId: string, name: string): string {
  return `${regionId}:${name.trim().toLowerCase()}`;
}

/** An admin's answer to whether two regions' PAX are the same person (names in lower case). */
export interface PaxDecision {
  regionA: string;
  nameA: string;
  regionB: string;
  nameB: string;
  same: boolean;
}

export interface PaxNode {
  key: string;
  regionId: string;
  /** Their name as written (from a listing in their own region, when there is one). */
  name: string;
}

/** Two PAX of different groups with the same name, for an admin to say whether they're one. */
export interface PaxCandidate {
  a: string;
  b: string;
}

export interface PaxGraph {
  nodes: Map<string, PaxNode>;
  /** The node each roster listing stands for, by `paxNodeKey(listing region, name as listed)`. */
  nodeOfListing: Map<string, string>;
  /** Each node's group: nodes in one group are one PAX. */
  groupOf: Map<string, string>;
  candidates: PaxCandidate[];
}

/**
 * Who's who across one organization's regions. Each name on a region's roster is a PAX of that
 * region, except:
 * - "Casper (SacTown)" on another region's roster is SacTown's Casper visiting (the region named
 *   with or without its F3/FiA prefix, ignoring spaces, punctuation and case). If that roster also
 *   has a Casper of its own, the two are known to be different PAX.
 * - "Casper (DR)" (Down Range) is the Casper of whichever region has one, when exactly one does;
 *   when none does it's a Casper of its own, and when several do it stays "Casper (DR)" until an
 *   admin says which one (if any) it is.
 * The same name in two regions isn't taken to be one PAX: unless known to be different, it's a
 * candidate for an admin to decide, and `decisions` (same or not) join or keep them apart.
 */
export function buildPaxGraph(
  regions: { id: string; name: string }[],
  rosters: { regionId: string; names: string[] }[],
  decisions: PaxDecision[],
): PaxGraph {
  const regionByKey = new Map<string, string>();
  for (const r of regions)
    for (const k of regionKeys(r.name)) regionByKey.set(k, r.id);
  const nodes = new Map<string, PaxNode>();
  const nodeOfListing = new Map<string, string>();
  const addNode = (regionId: string, name: string, own: boolean) => {
    const key = paxNodeKey(regionId, name);
    const had = nodes.get(key);
    if (!had || (own && had.name !== name))
      nodes.set(key, { key, regionId, name: own || !had ? name : had.name });
    return key;
  };
  const listingKey = (regionId: string, listed: string) =>
    paxNodeKey(regionId, listed);

  const downRange: { regionId: string; listed: string; base: string }[] = [];
  const visitors: { regionId: string; from: string; base: string }[] = [];
  for (const { regionId, names } of rosters)
    for (const raw of names) {
      const listed = raw.trim();
      if (!listed) continue;
      const match = listed.match(/^(.*\S)\s*\(([^()]+)\)$/);
      if (match && DOWN_RANGE.has(squash(match[2]!))) {
        downRange.push({ regionId, listed, base: match[1]!.trim() });
        continue;
      }
      const from = match
        ? regionKeys(match[2]!)
            .map((k) => regionByKey.get(k))
            .find(Boolean)
        : undefined;
      if (match && from) {
        const base = match[1]!.trim();
        nodeOfListing.set(
          listingKey(regionId, listed),
          addNode(from, base, from === regionId),
        );
        if (from !== regionId) visitors.push({ regionId, from, base });
      } else
        nodeOfListing.set(
          listingKey(regionId, listed),
          addNode(regionId, listed, true),
        );
    }

  // Down Range: the one PAX of that name, if there's exactly one.
  const named = (name: string) =>
    [...nodes.values()].filter(
      (n) => n.name.toLowerCase() === name.toLowerCase(),
    );
  const ambiguous = new Map<string, string>();
  for (const { regionId, listed, base } of downRange) {
    const same = named(base);
    if (same.length === 1)
      nodeOfListing.set(listingKey(regionId, listed), same[0]!.key);
    else if (!same.length)
      nodeOfListing.set(
        listingKey(regionId, listed),
        addNode(regionId, base, true),
      );
    else {
      const key = addNode(regionId, `${base} (DR)`, true);
      ambiguous.set(key, base.toLowerCase());
      nodeOfListing.set(listingKey(regionId, listed), key);
    }
  }

  // Groups: each node on its own, joined where an admin said they're the same.
  const parent = new Map([...nodes.keys()].map((k) => [k, k]));
  const find = (k: string): string => {
    let root = k;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(k, root);
    return root;
  };
  const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const different = new Set<string>();
  for (const d of decisions) {
    const a = paxNodeKey(d.regionA, d.nameA);
    const b = paxNodeKey(d.regionB, d.nameB);
    if (!nodes.has(a) || !nodes.has(b)) continue;
    if (d.same) parent.set(find(a), find(b));
    else different.add(pair(a, b));
  }
  // A roster with both "Casper" and "Casper (South Fork)" lists two different PAX.
  for (const { regionId, from, base } of visitors) {
    const own = paxNodeKey(regionId, base);
    if (nodes.has(own)) different.add(pair(own, paxNodeKey(from, base)));
  }
  const groupOf = new Map([...nodes.keys()].map((k) => [k, find(k)]));
  const membersOf = new Map<string, string[]>();
  for (const [k, g] of groupOf)
    membersOf.set(g, [...(membersOf.get(g) ?? []), k]);

  // Candidates: groups with a PAX of the same name, not yet decided or known apart.
  const byName = new Map<string, string[]>();
  for (const node of nodes.values()) {
    const name = ambiguous.get(node.key) ?? node.name.toLowerCase();
    byName.set(name, [...(byName.get(name) ?? []), node.key]);
  }
  const candidates: PaxCandidate[] = [];
  for (const keys of byName.values()) {
    if (keys.length < 2) continue;
    const seen = new Set<string>();
    for (let i = 0; i < keys.length; i++)
      for (let j = i + 1; j < keys.length; j++) {
        const [a, b] = [keys[i]!, keys[j]!];
        const [ga, gb] = [groupOf.get(a)!, groupOf.get(b)!];
        if (ga === gb || seen.has(pair(ga, gb))) continue;
        const apart = membersOf
          .get(ga)!
          .some((x) =>
            membersOf.get(gb)!.some((y) => different.has(pair(x, y))),
          );
        seen.add(pair(ga, gb));
        if (!apart) candidates.push({ a, b });
      }
  }
  return { nodes, nodeOfListing, groupOf, candidates };
}
