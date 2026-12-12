import { describe, expect, it } from "vitest";
import { buildPaxGraph, paxBaseName, paxNodeKey } from "./pax-names";

const F3 = ["F3 SacTown", "F3 DryCreek"];

describe("paxBaseName", () => {
  it("drops a region named in parentheses", () => {
    expect(paxBaseName("Baby Shark (Dry Creek)", F3)).toBe("Baby Shark");
    expect(paxBaseName("Baby Shark (DryCreek)", F3)).toBe("Baby Shark");
    expect(paxBaseName("Baby Shark (F3 Dry Creek)", F3)).toBe("Baby Shark");
    expect(paxBaseName(" Tinman  (sactown) ", F3)).toBe("Tinman");
  });

  it("drops a Down Range mark", () => {
    expect(paxBaseName("Atlas (DR)", F3)).toBe("Atlas");
    expect(paxBaseName("Atlas (dr)", [])).toBe("Atlas");
    expect(paxBaseName("Atlas (D.R.)", F3)).toBe("Atlas");
    expect(paxBaseName("Atlas (Down Range)", F3)).toBe("Atlas");
  });

  it("keeps parentheses that aren't one of the regions", () => {
    expect(paxBaseName("Cubby (2.0)", F3)).toBe("Cubby (2.0)");
    expect(paxBaseName("McLovin (Seattle)", F3)).toBe("McLovin (Seattle)");
    expect(paxBaseName("Plain", F3)).toBe("Plain");
  });

  it("only matches the regions it's given", () => {
    expect(paxBaseName("Bolt (Dry Creek)", ["FiA SacTown"])).toBe(
      "Bolt (Dry Creek)",
    );
  });
});

describe("buildPaxGraph", () => {
  const regions = [
    { id: "sac", name: "F3 SacTown" },
    { id: "sf", name: "F3 South Fork" },
    { id: "dc", name: "F3 DryCreek" },
  ];
  const group = (
    g: ReturnType<typeof buildPaxGraph>,
    region: string,
    listed: string,
  ) => g.groupOf.get(g.nodeOfListing.get(paxNodeKey(region, listed))!);

  it("takes 'Casper (SacTown)' to be SacTown's Casper", () => {
    const g = buildPaxGraph(
      regions,
      [
        { regionId: "sac", names: ["Casper"] },
        { regionId: "dc", names: ["Casper (SacTown)"] },
      ],
      [],
    );
    expect(group(g, "dc", "Casper (SacTown)")).toBe(group(g, "sac", "Casper"));
    expect(g.candidates).toEqual([]);
  });

  it("takes 'Casper (DR)' to be the only Casper, else asks", () => {
    const one = buildPaxGraph(
      regions,
      [
        { regionId: "sac", names: ["Casper"] },
        { regionId: "dc", names: ["Casper (DR)"] },
      ],
      [],
    );
    expect(group(one, "dc", "Casper (DR)")).toBe(group(one, "sac", "Casper"));
    const two = buildPaxGraph(
      regions,
      [
        { regionId: "sac", names: ["Casper"] },
        { regionId: "sf", names: ["Casper"] },
        { regionId: "dc", names: ["Casper (DR)"] },
      ],
      [],
    );
    const dr = group(two, "dc", "Casper (DR)");
    expect(dr).not.toBe(group(two, "sac", "Casper"));
    expect(dr).not.toBe(group(two, "sf", "Casper"));
    expect(two.nodes.get(dr!)?.name).toBe("Casper (DR)");
    expect(two.candidates).toHaveLength(3);
  });

  it("asks about the same name in two regions, and follows the answer", () => {
    const rosters = [
      { regionId: "sac", names: ["Casper"] },
      { regionId: "sf", names: ["casper"] },
    ];
    const asked = buildPaxGraph(regions, rosters, []);
    expect(group(asked, "sac", "Casper")).not.toBe(
      group(asked, "sf", "casper"),
    );
    expect(asked.candidates).toEqual([{ a: "sac:casper", b: "sf:casper" }]);
    const decision = {
      regionA: "sac",
      nameA: "casper",
      regionB: "sf",
      nameB: "casper",
    };
    const merged = buildPaxGraph(regions, rosters, [
      { ...decision, same: true },
    ]);
    expect(group(merged, "sac", "Casper")).toBe(group(merged, "sf", "casper"));
    expect(merged.candidates).toEqual([]);
    const apart = buildPaxGraph(regions, rosters, [
      { ...decision, same: false },
    ]);
    expect(apart.candidates).toEqual([]);
  });

  it("keeps 'Casper' and 'Casper (South Fork)' on one roster apart", () => {
    const g = buildPaxGraph(
      regions,
      [
        { regionId: "sac", names: ["Casper", "Casper (South Fork)"] },
        { regionId: "sf", names: ["Casper"] },
      ],
      [],
    );
    expect(group(g, "sac", "Casper (South Fork)")).toBe(
      group(g, "sf", "Casper"),
    );
    expect(group(g, "sac", "Casper")).not.toBe(group(g, "sf", "Casper"));
    expect(g.candidates).toEqual([]);
  });
});
