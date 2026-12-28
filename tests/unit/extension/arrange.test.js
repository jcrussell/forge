import { describe, it, expect } from "vitest";
import {
  DROP_ZONES,
  alignToScale,
  centre,
  clampPairSize,
  dropRegions,
  dropZone,
  expandShares,
  frameHolds,
  groupLayout,
  inset,
  pathMinSize,
  placement,
  sharesKeepingSiblings,
  sizes,
  splitSlot,
  tabStrip,
} from "../../../lib/extension/arrange.js";

describe("dropRegions", () => {
  it("should calculate correct left region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.left).toEqual({
      x: 0,
      y: 0,
      width: 300,
      height: 800,
    });
  });

  it("should calculate correct right region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.right).toEqual({
      x: 700,
      y: 0,
      width: 300,
      height: 800,
    });
  });

  it("should calculate correct top region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.top).toEqual({
      x: 0,
      y: 0,
      width: 1000,
      height: 240,
    });
  });

  it("should calculate correct bottom region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.bottom).toEqual({
      x: 0,
      y: 560,
      width: 1000,
      height: 240,
    });
  });

  it("should calculate correct center region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.center).toEqual({
      x: 300,
      y: 240,
      width: 400,
      height: 320,
    });
  });

  it("should handle offset rectangle", () => {
    const rect = { x: 100, y: 200, width: 500, height: 400 };
    const regions = dropRegions(rect, 0.2);
    expect(regions.left.x).toBe(100);
    expect(regions.right.x).toBe(500); // 100 + 500 * 0.8
    expect(regions.top.y).toBe(200);
    expect(regions.bottom.y).toBe(520); // 200 + 400 * 0.8
  });

  it("should handle different region widths", () => {
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    const regions = dropRegions(rect, 0.5);
    // With 50% region width, center should be zero size
    expect(regions.center.width).toBe(0);
    expect(regions.center.height).toBe(0);
  });

  it("should handle zero region width", () => {
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    const regions = dropRegions(rect, 0);
    expect(regions.left.width).toBe(0);
    expect(regions.center.width).toBe(100);
  });
});

describe("DROP_ZONES", () => {
  it("should have all expected zone values", () => {
    expect(DROP_ZONES.LEFT).toBe("LEFT");
    expect(DROP_ZONES.RIGHT).toBe("RIGHT");
    expect(DROP_ZONES.TOP).toBe("TOP");
    expect(DROP_ZONES.BOTTOM).toBe("BOTTOM");
    expect(DROP_ZONES.CENTER).toBe("CENTER");
    expect(DROP_ZONES.NONE).toBe("NONE");
  });

  it("should be frozen", () => {
    expect(Object.isFrozen(DROP_ZONES)).toBe(true);
  });
});

describe("dropZone", () => {
  // Standard test rectangle and regions
  const rect = { x: 0, y: 0, width: 1000, height: 800 };
  const regions = dropRegions(rect, 0.3);

  it("should detect center zone", () => {
    // Center is at x: 300-700, y: 240-560
    expect(dropZone(regions, [500, 400])).toBe(DROP_ZONES.CENTER);
  });

  it("should detect left zone", () => {
    // Left is at x: 0-300, full height
    expect(dropZone(regions, [100, 400])).toBe(DROP_ZONES.LEFT);
  });

  it("should detect right zone", () => {
    // Right is at x: 700-1000, full height
    expect(dropZone(regions, [850, 400])).toBe(DROP_ZONES.RIGHT);
  });

  it("should detect top zone", () => {
    // Top is at y: 0-240, full width (but center region excludes x: 300-700)
    // So top is detected at x: 500, y: 100 only in the overlap with center
    // Let's use a corner that's clearly only in top
    expect(dropZone(regions, [500, 100])).toBe(DROP_ZONES.TOP);
  });

  it("should detect bottom zone", () => {
    // Bottom is at y: 560-800, full width
    expect(dropZone(regions, [500, 700])).toBe(DROP_ZONES.BOTTOM);
  });

  it("should return NONE when pointer is outside all regions", () => {
    expect(dropZone(regions, [-100, -100])).toBe(DROP_ZONES.NONE);
    expect(dropZone(regions, [1500, 400])).toBe(DROP_ZONES.NONE);
  });

  it("should give center priority over edges", () => {
    // Point that could be in multiple regions - center wins
    const smallRegions = dropRegions(rect, 0.4);
    // At 40%, left goes to x=400, right starts at x=600
    // Center is x: 400-600, y: 320-480
    // So point at (400, 320) is at the corner of center
    expect(dropZone(smallRegions, [500, 400])).toBe(DROP_ZONES.CENTER);
  });

  it("should give left/right priority over top/bottom", () => {
    // Top-left corner is in both left and top regions
    // Left should win
    expect(dropZone(regions, [100, 100])).toBe(DROP_ZONES.LEFT);
    // Top-right corner
    expect(dropZone(regions, [900, 100])).toBe(DROP_ZONES.RIGHT);
    // Bottom-left corner
    expect(dropZone(regions, [100, 700])).toBe(DROP_ZONES.LEFT);
    // Bottom-right corner
    expect(dropZone(regions, [900, 700])).toBe(DROP_ZONES.RIGHT);
  });
});

// Seeded property tests of the layout arithmetic (docs/dev/hazards.md § 15).
// Each check runs over CASES seeded random inputs. A check that fails for a
// known bug is tolerated on the cases `when` picks out, under the bug's bead
// id, and must still fail on one of them: the fix deletes its entry, so a fix
// that forgets to, or a check that stops finding the bug, fails here. A
// failure `when` does not pick out fails as any other.
const TOLERATED = {
  // A gap too big for the slot is dropped, not shrunk to fit
  "P4 a bigger gap never gives a bigger frame": {
    bead: "forge-u8r1",
    when: (c) => c.rect.width <= c.more * 2 || c.rect.height <= c.more * 2,
  },
};

const CASES = 3000;

/** A deterministic PRNG (mulberry32): floats in [0, 1) */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));
const chance = (rng, p) => rng() < p;
const pick = (rng, values) => values[randInt(rng, 0, values.length - 1)];
const sum = (values) => values.reduce((a, b) => a + b, 0);

/** `count` cases built from a seeded rng each */
const cases = (make, count = CASES) =>
  Array.from({ length: count }, (_, i) => ({ seed: i + 1, ...make(mulberry32(i + 1)) }));

const randRect = (rng) => ({
  x: randInt(rng, -3000, 3000),
  y: randInt(rng, -3000, 3000),
  width: randInt(rng, 1, 4000),
  height: randInt(rng, 1, 4000),
});

const right = (r) => r.x + r.width;
const bottom = (r) => r.y + r.height;
const isWhole = (r) => [r.x, r.y, r.width, r.height].every(Number.isInteger);
const inside = (inner, outer) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  right(inner) <= right(outer) &&
  bottom(inner) <= bottom(outer);
const disjoint = (a, b) =>
  a.width <= 0 ||
  a.height <= 0 ||
  b.width <= 0 ||
  b.height <= 0 ||
  right(a) <= b.x ||
  right(b) <= a.x ||
  bottom(a) <= b.y ||
  bottom(b) <= a.y;

/**
 * One check per property: `fails(c)` is true for a case that breaks it. The
 * check passes when nothing fails, or, when it is tolerated, when something
 * still does.
 */
function property(name, all, fails) {
  const tolerated = TOLERATED[name];
  it(tolerated ? `${name} (tolerated: ${tolerated.bead})` : name, () => {
    const failing = all.filter((c) => fails(c));
    const known = tolerated ? failing.filter((c) => tolerated.when(c)) : [];
    const unknown = failing.filter((c) => !known.includes(c)).map((c) => c.seed);
    expect(unknown.slice(0, 10), `failing seeds, of ${unknown.length}`).toEqual([]);
    if (tolerated) {
      expect(
        known.length,
        `${tolerated.bead} no longer fails "${name}": delete its entry`
      ).toBeGreaterThan(0);
    }
  });
}

describe("TOLERATED", () => {
  it("names only checks that exist", () => {
    for (const name of Object.keys(TOLERATED)) expect(CHECKS, name).toContain(name);
  });
});
const CHECKS = [];
const check = (name, all, fails) => {
  CHECKS.push(name);
  property(name, all, fails);
};

describe("P1: sizes from shares", () => {
  const all = cases((rng) => {
    const count = randInt(rng, 1, 8);
    const kind = pick(rng, ["unset", "equal", "random"]);
    const share = rng();
    const shares = Array.from({ length: count }, () =>
      kind === "unset" ? 0 : kind === "equal" ? share : chance(rng, 0.2) ? 0 : rng()
    );
    return { total: randInt(rng, 0, 4000), shares, equal: kind !== "random" };
  });
  const of = (c) => sizes(c.total, c.shares);

  check("P1 whole pixels, none negative", all, (c) =>
    of(c).some((s) => !Number.isInteger(s) || s < 0)
  );
  check("P1 sum to the total", all, (c) => sum(of(c)) !== c.total);
  check(
    "P1 equal shares differ by at most 1px",
    all.filter((c) => c.equal),
    (c) => Math.max(...of(c)) - Math.min(...of(c)) > 1
  );
  // A resize writes every tile's share from its slot: a
  // slot a pixel short of its share would hand that pixel to the first tile
  check(
    "P1 shares taken from slots give those slots",
    cases((rng) => ({
      slots: Array.from({ length: randInt(rng, 2, 6) }, () => randInt(rng, 1, 1500)),
    })),
    ({ slots }) => {
      const total = sum(slots);
      return sizes(
        total,
        slots.map((slot) => slot / total)
      ).some((s, i) => s !== slots[i]);
    }
  );
  check("P1 the same answer twice, the arguments left alone", all, (c) => {
    const before = JSON.stringify(c.shares);
    return JSON.stringify(of(c)) !== JSON.stringify(of(c)) || JSON.stringify(c.shares) !== before;
  });
});

describe("P2: sizes with minimums", () => {
  const all = cases((rng) => {
    const count = randInt(rng, 1, 8);
    const total = randInt(rng, 0, 4000);
    const shares = Array.from({ length: count }, () => (chance(rng, 0.3) ? 0 : rng()));
    const scale = pick(rng, [50, 300, 1500]);
    const mins = Array.from({ length: count }, () =>
      chance(rng, 0.4) ? 0 : randInt(rng, 1, scale)
    );
    return { total, shares, mins };
  });
  const of = (c) => sizes(c.total, c.shares, c.mins);
  // A child without a minimum has one of a pixel (forge-k5o1)
  const needed = (mins) => sum(mins.map((min) => Math.max(min, 1)));
  const fit = all.filter((c) => sum(c.mins) > 0 && needed(c.mins) <= c.total);
  const tight = cases((rng) => {
    const count = randInt(rng, 2, 6);
    const mins = Array.from({ length: count }, (_, i) =>
      i > 0 && chance(rng, 0.5) ? 0 : randInt(rng, 1, 900)
    );
    const total = needed(mins) + randInt(rng, -3, 3);
    return { total, shares: mins.map(() => rng()), mins };
  });

  check("P2 none negative", all, (c) => of(c).some((s) => s < 0));
  check("P2 whole pixels that sum to the total", all, (c) => {
    const s = of(c);
    return !s.every(Number.isInteger) || sum(s) !== c.total;
  });
  check("P2 every minimum, when they fit", fit, (c) => of(c).some((s, i) => s < c.mins[i]));
  check(
    "P2 every minimum, when they only just fit",
    tight.filter((c) => needed(c.mins) <= c.total),
    (c) => of(c).some((s, i) => s < c.mins[i])
  );
  check(
    "P2 with a minimum, a pixel for every child when there are enough",
    [...all, ...tight].filter((c) => sum(c.mins) > 0 && c.total >= c.mins.length),
    (c) => of(c).some((s) => s < 1)
  );
  check(
    "P2 at least 1px each, when they do not fit",
    all.filter((c) => sum(c.mins) >= c.total && c.total >= c.mins.length),
    (c) => of(c).some((s) => s < 1)
  );
});

describe("P3: split slots", () => {
  const all = cases((rng) => {
    const rect = randRect(rng);
    const horizontal = chance(rng, 0.5);
    const count = randInt(rng, 1, 8);
    const shares = Array.from({ length: count }, () => (chance(rng, 0.3) ? 0 : rng()));
    const mins = chance(rng, 0.5)
      ? []
      : Array.from({ length: count }, () => (chance(rng, 0.5) ? 0 : randInt(rng, 1, 1500)));
    const total = horizontal ? rect.width : rect.height;
    return { rect, horizontal, total, shares, sizes: sizes(total, shares, mins) };
  });
  const slots = (c) => c.sizes.map((_, i) => splitSlot(c.rect, c.horizontal, c.sizes, i));

  check("P3 whole pixels", all, (c) => !slots(c).every(isWhole));
  check("P3 inside the container", all, (c) => slots(c).some((s) => !inside(s, c.rect)));
  check("P3 do not overlap", all, (c) => {
    const s = slots(c);
    return s.some((a, i) => s.some((b, j) => i < j && !disjoint(a, b)));
  });
  check("P3 tile the container", all, (c) => {
    const s = slots(c);
    const along = c.horizontal ? ["x", "width", right] : ["y", "height", bottom];
    const across = c.horizontal ? ["y", "height"] : ["x", "width"];
    return (
      s[0][along[0]] !== c.rect[along[0]] ||
      along[2](s[s.length - 1]) !== along[2](c.rect) ||
      s.some((a, i) => i > 0 && a[along[0]] !== along[2](s[i - 1])) ||
      s.some((a) => a[across[0]] !== c.rect[across[0]] || a[across[1]] !== c.rect[across[1]])
    );
  });
});

describe("P3: placing a slot on the screen", () => {
  const all = cases((rng) => ({
    value: randInt(rng, -4000, 4000),
    scale: randInt(rng, 1, 4),
    outer: randRect(rng),
    inner: { width: randInt(rng, 1, 4000), height: randInt(rng, 1, 4000) },
  }));

  // The layout's slots are checked above in logical pixels; on a HiDPI Wayland
  // display move() rounds them to the buffer scale
  check("P3 buffer-scale alignment moves a value by at most half the scale", all, (c) => {
    const aligned = alignToScale(c.value, c.scale);
    return aligned % c.scale !== 0 || Math.abs(aligned - c.value) > c.scale / 2;
  });
  check("P3 a centred rect that fits is whole pixels inside", all, (c) => {
    if (c.inner.width > c.outer.width || c.inner.height > c.outer.height) return false;
    const { x, y } = centre(c.outer, c.inner);
    return !isWhole({ x, y, ...c.inner }) || !inside({ x, y, ...c.inner }, c.outer);
  });
});

describe("P4: the gap inset", () => {
  const all = cases((rng) => {
    const rect = chance(rng, 0.3)
      ? { ...randRect(rng), width: randInt(rng, 1, 200), height: randInt(rng, 1, 200) }
      : randRect(rng);
    const gap = chance(rng, 0.2) ? 0 : randInt(rng, 1, chance(rng, 0.5) ? 40 : 600);
    return { rect, gap, more: gap + randInt(rng, 1, 300) };
  });

  check("P4 the frame is inside the slot", all, (c) => !inside(inset(c.rect, c.gap), c.rect));
  check("P4 no side is inset by more than the gap", all, (c) => {
    const f = inset(c.rect, c.gap);
    return [
      f.x - c.rect.x,
      f.y - c.rect.y,
      right(c.rect) - right(f),
      bottom(c.rect) - bottom(f),
    ].some((d) => d < 0 || d > c.gap);
  });
  check("P4 a gap of 0 leaves the slot as it is", all, (c) => {
    return JSON.stringify(inset(c.rect, 0)) !== JSON.stringify(c.rect);
  });
  check("P4 a bigger gap never gives a bigger frame", all, (c) => {
    return !inside(inset(c.rect, c.more), inset(c.rect, c.gap));
  });
});

describe("P8: placing a window", () => {
  const all = cases((rng) => {
    const workArea = {
      x: randInt(rng, -2000, 2000),
      y: randInt(rng, -2000, 2000),
      width: randInt(rng, 300, 3000),
      height: randInt(rng, 300, 2000),
    };
    // On the work area or a little off it
    const rect = {
      x: workArea.x + randInt(rng, -200, workArea.width),
      y: workArea.y + randInt(rng, -200, workArea.height),
      width: randInt(rng, 1, workArea.width),
      height: randInt(rng, 1, workArea.height),
    };
    const min = chance(rng, 0.5)
      ? { min_width: randInt(rng, 0, 3500), min_height: randInt(rng, 0, 2500) }
      : null;
    return { rect, limits: { min, workArea, scale: randInt(rng, 1, 3), clamp: chance(rng, 0.6) } };
  });
  const place = (c) => placement(c.rect, c.limits);
  // Per axis: the request, the size Mutter commits and the work area's extent
  const axes = (c) => {
    const p = place(c);
    const { min, workArea: wa } = c.limits;
    return [
      { at: p.x, size: p.width, frame: p.frameWidth, from: wa.x, room: wa.width },
      { at: p.y, size: p.height, frame: p.frameHeight, from: wa.y, room: wa.height },
    ].map((axis, i) => {
      const slot = i === 0 ? c.rect.width : c.rect.height;
      const least = min ? (i === 0 ? min.min_width : min.min_height) : 0;
      return { ...axis, slot, start: i === 0 ? c.rect.x : c.rect.y, least };
    });
  };

  check("P8 a clamp never changes the size asked for", all, (c) => {
    return axes(c).some((a) => a.size !== alignToScale(a.slot, c.limits.scale));
  });
  check("P8 the frame is never below the window's minimum", all, (c) => {
    return axes(c).some((a) => a.frame < Math.max(a.size, a.least));
  });
  check("P8 without a minimum the frame is the size asked for", all, (c) => {
    return !c.limits.min && axes(c).some((a) => a.frame !== a.size);
  });
  check("P8 a clamped frame that fits ends inside the work area", all, (c) => {
    if (!c.limits.clamp) return false;
    return axes(c).some((a) => a.frame <= a.room && a.at + a.frame > a.from + a.room);
  });
  check("P8 a frame larger than the work area is not moved out past its start", all, (c) => {
    // At a higher scale the alignment can round the start out by a pixel
    if (c.limits.scale !== 1) return false;
    return axes(c).some((a) => a.frame > a.room && a.at < a.from && a.start >= a.from);
  });
  check("P8 without the clamp only a minimum above the slot moves the window", all, (c) => {
    if (c.limits.clamp) return false;
    return axes(c).some((a) => a.least <= a.slot && a.at !== alignToScale(a.start, c.limits.scale));
  });
  check("P8 a minimum above the slot moves the window in even without the clamp", all, (c) => {
    if (c.limits.scale !== 1) return false;
    return axes(c).some(
      (a) =>
        a.least > a.slot && a.least <= a.room && (a.at < a.from || a.at + a.least > a.from + a.room)
    );
  });
  check("P8 a rect inside the work area is asked for as it is", all, (c) => {
    if (c.limits.scale !== 1 || c.limits.min || !inside(c.rect, c.limits.workArea)) return false;
    return ["x", "y", "width", "height"].some((key) => place(c)[key] !== c.rect[key]);
  });
  check("P8 without a work area nothing is clamped", all, (c) => {
    const p = placement(c.rect, { ...c.limits, workArea: null });
    return Object.keys(c.rect).some((k) => p[k] !== alignToScale(c.rect[k], c.limits.scale));
  });
});

describe("P5: a stacked or tabbed group", () => {
  const all = cases((rng) => {
    const rect = chance(rng, 0.3)
      ? { ...randRect(rng), height: randInt(rng, 1, 300) }
      : randRect(rng);
    return {
      rect,
      barHeight: randInt(rng, 1, 200) * pick(rng, [1, 2]),
      count: randInt(rng, 1, 8),
      stacked: chance(rng, 0.5),
      position: pick(rng, ["top", "bottom"]),
    };
  });
  const of = (c) => {
    const rows = c.stacked ? c.count : 1;
    const { barSize, content } = groupLayout(c.rect, c.barHeight, rows, c.position);
    // Without a gap or a border the strip is the group's own band
    return { content, strip: tabStrip(c.rect, 0, 0, 4, barSize, c.position) };
  };

  check("P5 the content is inside the group", all, (c) => !inside(of(c).content, c.rect));
  check("P5 the content is at least 1px high", all, (c) => of(c).content.height < 1);
  check("P5 the title bars keep their height when they fit", all, (c) => {
    const rows = c.stacked ? c.count : 1;
    if (c.barHeight * rows >= c.rect.height) return false;
    return groupLayout(c.rect, c.barHeight, rows, c.position).barSize !== c.barHeight * rows;
  });
  check("P5 the title bars are inside the group", all, (c) => !inside(of(c).strip, c.rect));
  check("P5 the title bars and the content do not overlap", all, (c) => {
    const { content, strip } = of(c);
    return !disjoint(content, strip);
  });
});

describe("P6: a resize", () => {
  const pairs = cases((rng) => {
    const first = randInt(rng, 0, 2000);
    const second = randInt(rng, 0, 2000);
    const total = first + second;
    return {
      first,
      second,
      total,
      requested: randInt(rng, -500, total + 500),
      minFirst: chance(rng, 0.3) ? 0 : randInt(rng, 0, 1500),
      minSecond: chance(rng, 0.3) ? 0 : randInt(rng, 0, 1500),
    };
  });
  const clamp = (c, requested = c.requested) =>
    clampPairSize(c.first, c.second, requested, c.minFirst, c.minSecond);

  check("P6 a pair resize stays inside the pair", pairs, (c) => {
    const size = clamp(c);
    return size < 0 || size > c.total;
  });
  check("P6 a pair resize keeps both minimums when they fit", pairs, (c) => {
    if (c.minFirst + c.minSecond > c.total) return false;
    if (c.first < c.minFirst || c.second < c.minSecond) return false;
    const size = clamp(c);
    return size < c.minFirst || c.total - size < c.minSecond;
  });
  check("P6 a pair resize leaves neither further below its minimum", pairs, (c) => {
    const size = clamp(c);
    return size < Math.min(c.first, c.minFirst) || c.total - size < Math.min(c.second, c.minSecond);
  });
  check(
    "P6 a pair resize for no change changes nothing",
    pairs,
    (c) => clamp(c, c.first) !== c.first
  );
  check("P6 a pair resize never goes past the request", pairs, (c) => {
    const size = clamp(c);
    return c.requested >= c.first ? size > c.requested : size < c.requested;
  });

  check("P6 a pair resize leaves both a size when each has one and a minimum", pairs, (c) => {
    if (c.first < 1 || c.second < 1) return false;
    const size = clamp({ ...c, minFirst: c.minFirst || 1, minSecond: c.minSecond || 1 });
    return size < 1 || c.total - size < 1;
  });

  const paths = cases((rng) => {
    const sizes = Array.from({ length: randInt(rng, 1, 6) }, () => randInt(rng, 1, 2000));
    const index = randInt(rng, 0, sizes.length - 1);
    const size = sum(sizes) - sizes[index] + randInt(rng, 1, sizes[index] + 1000);
    return { sizes, index, size };
  });
  check("P6 a path resize keeps the other children's sizes", paths, (c) => {
    const { shares, childSize } = sharesKeepingSiblings(c.sizes, c.index, c.size);
    return (
      Math.abs(sum(shares) - 1) > 1e-9 ||
      shares.some((s) => s < 0 || s > 1) ||
      childSize !== c.size - (sum(c.sizes) - c.sizes[c.index]) ||
      shares.some((s, i) => i !== c.index && Math.abs(s * c.size - c.sizes[i]) > 1e-6)
    );
  });
  check("P6 a path resize for no change changes nothing", paths, (c) => {
    const size = sum(c.sizes);
    const { shares } = sharesKeepingSiblings(c.sizes, c.index, size);
    return shares.some((s, i) => s !== c.sizes[i] / size);
  });

  // Containers split along the axis inside each other: the resized window's side
  // of each one, and what the others in it take
  const nests = cases((rng) => {
    const levels = [];
    let size = randInt(rng, 1, 2000);
    for (let i = randInt(rng, 1, 5); i > 0; i--) {
      levels.unshift({ size, min: randInt(rng, 1, chance(rng, 0.3) ? size + 200 : size) });
      size += randInt(rng, 0, 1000);
    }
    return { size, levels };
  });
  check("P6 a path resize takes no level below its minimum, or any it started with", nests, (c) => {
    const taken = c.size - pathMinSize(c.size, c.levels);
    return taken < 0 || c.levels.some((l) => l.size - taken < Math.min(l.size, l.min));
  });
  check("P6 a path resize stops only when a level is at its minimum", nests, (c) => {
    const taken = c.size - pathMinSize(c.size, c.levels);
    return !c.levels.some((l) => l.size - taken <= l.min);
  });

  const expands = cases((rng) => {
    const parentSize = randInt(rng, 100, 4000);
    const nodeShare = rng() * 0.9 + 0.05;
    const pairShare = rng() * (1 - nodeShare);
    const room = (share) => share * parentSize;
    return {
      parentSize,
      nodeShare,
      pairShare,
      delta: pick(rng, [-1, 1]) * randInt(rng, 0, 600),
      minNode: chance(rng, 0.4) ? 0 : randInt(rng, 0, room(nodeShare)),
      minPair: chance(rng, 0.4) ? 0 : randInt(rng, 0, room(pairShare)),
    };
  });
  const expand = (c, delta = c.delta) =>
    expandShares(c.nodeShare, c.pairShare, delta, c.parentSize, c.minNode, c.minPair);
  const floor = (min, c) => Math.max(min, 1) / c.parentSize - 1e-9;

  check("P6 an expand keeps the pair's combined share", expands, (c) => {
    const [node, pair] = expand(c);
    return Math.abs(node + pair - (c.nodeShare + c.pairShare)) > 1e-9;
  });
  check("P6 an expand leaves both shares in [0, 1]", expands, (c) =>
    expand(c).some((s) => s < 0 || s > 1)
  );
  check("P6 an expand stops at the minimums (at least 1px)", expands, (c) => {
    const [node, pair] = expand(c);
    return (
      (pair < floor(c.minPair, c) && pair < c.pairShare) ||
      (node < floor(c.minNode, c) && node < c.nodeShare)
    );
  });
  check(
    "P6 an expand never shrinks, a shrink never grows, neither past the request",
    expands,
    (c) => {
      const [node] = expand(c);
      const moved = (node - c.nodeShare) * c.parentSize;
      return c.delta >= 0
        ? moved < -1e-6 || moved > c.delta + 1e-6
        : moved > 1e-6 || moved < c.delta - 1e-6;
    }
  );
  check("P6 an expand by 0 changes nothing", expands, (c) => {
    const [node, pair] = expand(c, 0);
    return node !== c.nodeShare || pair !== c.pairShare;
  });
});

describe("sizes", () => {
  // forge-oq4z: the remainder goes a pixel at a time from the first child, as
  // i3 spreads it, with or without minimums
  it("spreads the rounding remainder a pixel at a time from the first child", () => {
    expect(sizes(1000, [0, 0, 0])).toEqual([334, 333, 333]);
    expect(sizes(1000, [0, 0, 0, 0, 0, 0], [100, 100, 100, 100, 100, 100])).toEqual([
      167, 167, 167, 167, 166, 166,
    ]);
  });

  // forge-bvob: fewer pixels than children, minimums that do not fit. The 1px
  // floor of each child overshot the total and the remainder fold put the
  // overshoot on one child: [1, 1, 1, -4, 1, 1, 1].
  it("gives no child a negative size when there is less than a pixel each", () => {
    expect(
      sizes(2, [0.36, 0, 0.42, 0.72, 0.88, 0.03, 0], [720, 372, 110, 0, 500, 1054, 0])
    ).toEqual([1, 1, 0, 0, 0, 0, 0]);
  });
});

describe("groupLayout", () => {
  // forge-ahk2: seven 200px stacked headers in a 1040px group shrink to fit
  it("shrinks title bars taller than the group to leave the content a pixel", () => {
    const rect = { x: 960, y: 36, width: 956, height: 1040 };
    expect(groupLayout(rect, 200, 7, "top")).toEqual({
      barSize: 1036,
      content: { x: 960, y: 1072, width: 956, height: 4 },
    });
    expect(groupLayout(rect, 200, 5, "top").barSize).toBe(1000);
  });
});

describe("clampPairSize", () => {
  // forge-nz2z: a pair that starts below a minimum that fits is not pulled up
  // to it by a request for no change, or past the request by any other
  it("moves a pair that starts below a minimum only toward the request", () => {
    expect(clampPairSize(200, 800, 200, 300, 0)).toBe(200);
    expect(clampPairSize(800, 200, 800, 0, 300)).toBe(800);
    expect(clampPairSize(200, 800, 250, 300, 0)).toBe(250);
    expect(clampPairSize(200, 800, 150, 300, 0)).toBe(200);
    expect(clampPairSize(200, 800, 600, 300, 0)).toBe(600);
  });
});

describe("P7: drop zones", () => {
  const all = cases((rng) => {
    const rect = chance(rng, 0.3)
      ? { ...randRect(rng), width: randInt(rng, 1, 40), height: randInt(rng, 1, 40) }
      : randRect(rng);
    // A point in the frame, often on its edges, or just outside
    const along = (start, size) =>
      pick(rng, [
        start,
        start + size - 1,
        start + size,
        start - 1,
        start + randInt(rng, 0, size - 1),
        start + randInt(rng, 0, size - 1),
      ]);
    return {
      rect,
      ratio: pick(rng, [0.3, 0.5]),
      point: [along(rect.x, rect.width), along(rect.y, rect.height)],
    };
  });
  // The frame holds the pixels [x, x + width): its far edge is its neighbour's
  const inFrame = (r, [px, py]) => r.x <= px && px < right(r) && r.y <= py && py < bottom(r);
  const regionsOf = (c) => dropRegions(c.rect, c.ratio);
  const zoneOf = (c) => dropZone(regionsOf(c), c.point);
  const NAMES = ["left", "right", "top", "bottom", "center"];

  check("P7 every region has whole-pixel edges", all, (c) =>
    NAMES.some((n) => !isWhole(regionsOf(c)[n]))
  );
  check(
    "P7 a point in the frame is in a zone",
    all.filter((c) => inFrame(c.rect, c.point)),
    (c) => zoneOf(c) === DROP_ZONES.NONE
  );
  check("P7 the target finder's frame is [x, x + width)", all, (c) => {
    return frameHolds(c.rect, c.point) !== inFrame(c.rect, c.point);
  });
  check(
    "P7 a point outside the frame is in none",
    all.filter((c) => !inFrame(c.rect, c.point)),
    (c) => zoneOf(c) !== DROP_ZONES.NONE
  );
  check(
    "P7 the edge zones and the center do not overlap",
    all.filter((c) => inFrame(c.rect, c.point)),
    (c) => {
      const r = regionsOf(c);
      const holding = ["left", "right", "center"].filter((n) => inFrame(r[n], c.point));
      const rows = ["top", "bottom", "center"].filter((n) => inFrame(r[n], c.point));
      return holding.length > 1 || rows.length > 1;
    }
  );
});
