/**
 * The layout arithmetic: numbers and rects in, numbers and rects out. The tree
 * walks its nodes, reads the settings and the windows' minimum sizes, and asks
 * here where each one goes; nothing here imports GNOME, reads a setting or
 * touches an actor, so every function gives the same answer for the same
 * arguments and the tests check them as properties over seeded random input
 * (tests/unit/extension/arrange.test.js).
 *
 * @typedef {{x: number, y: number, width: number, height: number}} Rect
 */

/**
 * A work area with the screen-edge margins taken off.
 * @param {Rect} rect
 * @param {{top: number, bottom: number, left: number, right: number}} margins
 * @returns {Rect}
 */
export function applyMargins(rect, margins) {
  return {
    x: rect.x + margins.left,
    y: rect.y + margins.top,
    width: rect.width - margins.left - margins.right,
    height: rect.height - margins.top - margins.bottom,
  };
}

/**
 * `rect` with `gap` taken off every side. A rect too small to hold the gap on
 * both sides keeps its size.
 * @param {Rect} rect
 * @param {number} gap
 * @returns {Rect}
 */
export function inset(rect, gap) {
  let { x, y, width, height } = rect;
  if (width > gap * 2 && height > gap * 2) {
    x += gap;
    y += gap;
    width -= gap * 2;
    height -= gap * 2;
  }
  return { x, y, width, height };
}

/**
 * The slot of child `index` of a split: the children sit end to end along the
 * split axis from the container's origin and span the other axis.
 * @param {Rect} rect the container
 * @param {boolean} horizontal whether the children sit side by side
 * @param {number[]} sizes each child's size along the split axis
 * @param {number} index
 * @returns {Rect}
 */
export function splitSlot(rect, horizontal, sizes, index) {
  let offset = 0;
  for (let i = 0; i < index; i++) offset += sizes[i];
  return horizontal
    ? { x: rect.x + offset, y: rect.y, width: sizes[index], height: rect.height }
    : { x: rect.x, y: rect.y + offset, width: rect.width, height: sizes[index] };
}

/**
 * Divide `total` pixels among children by share. The sizes are whole pixels
 * and sum to `total`.
 *
 * Shares that sum to less than 1 are scaled up together: a child that does not
 * tile can still hold a share (a maximized window, one minimized without the
 * shell's minimize signal, or one given 1/n when its siblings had none).
 *
 * @param {number} total
 * @param {number[]} shares each child's share; one not above 0 is an equal share
 * @param {number[]} [mins] each child's minimum size, honoured by taking space
 *   from the children with room to spare, as i3 does (forge-s6g). Empty, or
 *   all 0, to ignore minimums.
 * @returns {number[]}
 */
export function sizes(total, shares, mins = []) {
  const percents = shares.map((share) => (share > 0 ? share : 1.0 / shares.length));
  const percentTotal = percents.reduce((a, b) => a + b, 0);
  // A share written from a slot (slot / total) must give that slot back: its product
  // can fall just under the whole pixel (412.9999)
  const result = percents.map((percent) => Math.floor((percent / percentTotal) * total + 1e-6));

  const minTotal = mins.reduce((a, b) => a + b, 0);
  if (minTotal > 0) redistributeForMinSizes(result, mins, minTotal, total);

  // Bug #330: the sizes sum to the total. The rounding remainder goes a pixel
  // at a time from the first child, as i3 spreads it (render.c
  // precalculate_sizes), so equal shares differ by a pixel at most
  // (forge-oq4z). A pixel taken back (the minimums' rounding gave out too
  // much) skips a child at its minimum.
  let left = total - result.reduce((a, b) => a + b, 0);
  const step = Math.sign(left);
  while (left !== 0) {
    const before = left;
    for (let i = 0; i < result.length && left !== 0; i++) {
      if (step < 0 && result[i] <= (mins[i] || 0)) continue;
      result[i] += step;
      left -= step;
    }
    // Every child at its minimum: the one with the most room takes the rest
    if (left === before) {
      result[mostShrinkableIndex(result, mins)] += left;
      break;
    }
  }
  return result;
}

// forge-s6g: floor each child at its minimum and shrink the children with
// slack proportionally to absorb the deficit, preserving the total.
function redistributeForMinSizes(sizes, mins, minTotal, total) {
  // The container can't satisfy every minimum: fall back to a min-proportional
  // split so nothing goes negative and the children still fill the parent.
  if (minTotal >= total) {
    // At least 1px when there is a pixel for each: a child with min 0 would
    // otherwise floor to 0, and a zero-size rect is never applied, so the
    // window would keep stale geometry overlapping its siblings (forge-l8av).
    // With fewer pixels than children some get none, as without minimums: a
    // 1px floor each would overshoot the total, and the remainder fold would
    // put the overshoot on one child as a negative size (forge-bvob).
    const floor = total >= sizes.length ? 1 : 0;
    for (let i = 0; i < sizes.length; i++) {
      sizes[i] = Math.max(floor, Math.floor((mins[i] / minTotal) * total));
    }
    // Trim any over-allocation (the 1px floors, rounding) off the largest
    // children, never below the floor, so the sum stays exact and the
    // remainder fold in sizes() can't push a floored child back to 0.
    let over = sizes.reduce((a, b) => a + b, 0) - total;
    while (over > 0) {
      let idx = -1;
      let best = floor;
      for (let i = 0; i < sizes.length; i++) {
        if (sizes[i] > best) {
          best = sizes[i];
          idx = i;
        }
      }
      if (idx === -1) break; // every child already at the floor
      sizes[idx]--;
      over--;
    }
    return;
  }
  let deficit = 0;
  let slackTotal = 0;
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] < mins[i]) deficit += mins[i] - sizes[i];
    else slackTotal += sizes[i] - mins[i];
  }
  if (deficit === 0) return;
  // Raise constrained children to their minimum.
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] < mins[i]) sizes[i] = mins[i];
  }
  if (slackTotal <= 0) return;
  // Shrink the children with slack proportionally, never below their minimum.
  // slackTotal always exceeds the deficit here (total - minTotal > 0), so the
  // deficit is fully absorbed; sizes() reconciles any rounding leftover.
  for (let i = 0; i < sizes.length && deficit > 0; i++) {
    const slack = sizes[i] - mins[i];
    if (slack <= 0) continue;
    const take = Math.min(slack, Math.round((deficit * slack) / slackTotal));
    sizes[i] -= take;
  }
}

// forge-s6g: the index of the child with the most room above its minimum.
function mostShrinkableIndex(sizes, mins) {
  let best = 0;
  let bestSlack = -Infinity;
  for (let i = 0; i < sizes.length; i++) {
    const slack = sizes[i] - (mins[i] || 0);
    if (slack > bestSlack) {
      bestSlack = slack;
      best = i;
    }
  }
  return best;
}

/**
 * Where a stacked or tabbed group at `rect` puts its children and how tall
 * its title bar strip is. Every child gets the same content rect beside the
 * strip; the focused one is raised. A stacked group has one bar per child in
 * a column, a tabbed one a single row of tabs.
 *
 * Bars that do not fit in the group shrink to leave the content at least a
 * pixel, so the strip and the content stay inside the group, apart
 * (forge-ahk2; before, the content was squeezed to a pixel under a strip
 * that ran past the group, forge-aydd).
 *
 * @param {Rect} rect the group
 * @param {number} barHeight one title bar; 0 when they are hidden
 * @param {number} rows the rows of title bars: a stacked group's tiled
 *   children, 1 for a tabbed group
 * @param {"top" | "bottom"} position where the strip sits (forge-drf): on top
 *   the content is below it, at the bottom the content starts at the top
 * @returns {{barSize: number, content: Rect}}
 */
export function groupLayout(rect, barHeight, rows, position) {
  const bar = Math.min(barHeight, Math.max(Math.floor((rect.height - 1) / rows), 0));
  const barSize = bar * rows;
  return {
    barSize,
    content: {
      x: rect.x,
      y: position === "bottom" ? rect.y : rect.y + barSize,
      width: rect.width,
      height: Math.max(rect.height - barSize, 1),
    },
  };
}

/**
 * Where the title bar strip of a stacked or tabbed group at `rect` goes, as a
 * child whose border is `borderWidth` wide sees it: inside the group's gap,
 * widened and pulled out by a tuning offset over the content's border.
 * @param {Rect} rect the group
 * @param {number} gap the group's gap
 * @param {number} borderWidth the child's themed border width (0 for a container)
 * @param {number} adjust the tuning offset, scaled to the display
 * @param {number} barSize the strip's height (groupLayout)
 * @param {"top" | "bottom"} position
 * @returns {Rect}
 */
export function tabStrip(rect, gap, borderWidth, adjust, barSize, position) {
  const inner = inset(rect, gap);
  let y;
  if (position === "bottom") y = inner.y + inner.height - barSize;
  else y = gap === 0 ? inner.y : inner.y - adjust;
  return {
    x: inner.x - (gap + borderWidth * 2) / (adjust * 2),
    y,
    width: inner.width + (borderWidth * 2 + gap) / adjust,
    height: barSize,
  };
}

/**
 * The size of the first of two neighbours after a resize asks for
 * `requested`: the two keep their combined size `first + second`, and neither
 * goes below its minimum (forge-ext/forge#546), or, when it already is below
 * it, any further below. An edge moves only toward the request: a pair that
 * starts below a minimum is not pulled up to it, so a request for no change
 * changes nothing (forge-nz2z).
 * @param {number} first the first's size at the start of the grab
 * @param {number} second the second's size at the start of the grab
 * @param {number} requested the size the resize asks for the first
 * @param {number} minFirst
 * @param {number} minSecond
 * @returns {number}
 */
export function clampPairSize(first, second, requested, minFirst, minSecond) {
  const total = first + second;
  return Math.min(
    Math.max(requested, Math.min(first, minFirst)),
    total - Math.min(second, minSecond)
  );
}

/**
 * The shares of a container split along the resized axis that becomes `size`
 * long, when the child at `index`, the one holding the resized window, takes
 * the whole change and the others keep their `sizes` (forge-ext/forge#550).
 * `childSize` is the size the child at `index` gets.
 * @param {number[]} sizes the children's sizes at the start of the grab
 * @param {number} index
 * @param {number} size
 * @returns {{shares: number[], childSize: number}}
 */
export function sharesKeepingSiblings(sizes, index, size) {
  const others = sizes.reduce((sum, s, i) => (i === index ? sum : sum + s), 0);
  const childSize = size - others;
  return { shares: sizes.map((s, i) => (i === index ? childSize : s) / size), childSize };
}

/**
 * The smallest a container `size` long can get when, as in
 * sharesKeepingSiblings, only the children on the way to the resized window
 * give up space: the one with the least room above its minimum stops it.
 * `levels` holds that child of each container on the way that is split along
 * the resized axis; with none, the container has no such minimum (0).
 * @param {number} size the container's size at the start of the grab
 * @param {{size: number, min: number}[]} levels
 * @returns {number}
 */
export function pathMinSize(size, levels) {
  if (levels.length === 0) return 0;
  const room = Math.min(...levels.map((level) => level.size - level.min));
  return size - Math.max(room, 0);
}

/**
 * The shares of a node and its split pair after a keyboard expand grows the
 * node by `deltaPx` (a shrink is a negative delta) of a parent `parentSize`
 * long: the pair gives up what the node takes, and the two stop at their
 * minimum sizes, as in a pointer resize (clampPairSize), and never below a
 * pixel. i3 likewise refuses to resize a window below a pixel.
 * Taken past a pair's edge, a share would reach 0, and the tree gives a tile
 * with no share an equal one (forge-n25a).
 * @param {number} nodeShare
 * @param {number} pairShare
 * @param {number} deltaPx
 * @param {number} parentSize
 * @param {number} minNode the node's minimum size along the split
 * @param {number} minPair the pair's
 * @returns {[number, number]} the node's and the pair's share
 */
export function expandShares(nodeShare, pairShare, deltaPx, parentSize, minNode, minPair) {
  const first = nodeShare * parentSize;
  const second = pairShare * parentSize;
  const size = clampPairSize(
    first,
    second,
    first + deltaPx,
    Math.max(minNode, 1),
    Math.max(minPair, 1)
  );
  const delta = (size - first) / parentSize;
  return [nodeShare + delta, pairShare - delta];
}

/**
 * The shares of a node and its split pair when the node takes `ratio` of the
 * space the two share (forge-zlg, the golden ratio).
 * @param {number} nodeShare
 * @param {number} pairShare
 * @param {number} ratio
 * @returns {[number, number]} the node's and the pair's share
 */
export function ratioShares(nodeShare, pairShare, ratio) {
  const combined = nodeShare + pairShare;
  return [combined * ratio, combined * (1 - ratio)];
}

/** Where on the tile under the pointer a dragged tile drops */
export const DROP_ZONES = Object.freeze({
  LEFT: "LEFT",
  RIGHT: "RIGHT",
  TOP: "TOP",
  BOTTOM: "BOTTOM",
  CENTER: "CENTER",
  NONE: "NONE",
});

/**
 * Whether the frame `rect` holds the point: the pixels [x, x + width) by
 * [y, y + height). Its far edge is the first pixel of the tile beside it, so
 * the tile under the pointer is one tile, and a point it holds is in one of
 * its drop zones (forge-gnow).
 * @param {Rect} rect
 * @param {number[]} point [x, y]
 * @returns {boolean}
 */
export function frameHolds(rect, point) {
  const [px, py] = point;
  return rect.x <= px && px < rect.x + rect.width && rect.y <= py && py < rect.y + rect.height;
}

/**
 * The five drop regions of a tile's frame: an edge band `ratio` of its size
 * deep on each side, rounded down to whole pixels, and the center between
 * them. They partition the frame (frameHolds).
 * @param {Rect} rect the tile's frame
 * @param {number} ratio how deep an edge band is, as a part of the frame (0-0.5)
 * @returns {{left: Rect, right: Rect, top: Rect, bottom: Rect, center: Rect}}
 */
export function dropRegions(rect, ratio) {
  const { x, y, width, height } = rect;
  const side = Math.floor(width * ratio);
  const end = Math.floor(height * ratio);
  return {
    left: { x, y, width: side, height },
    right: { x: x + width - side, y, width: side, height },
    top: { x, y, width, height: end },
    bottom: { x, y: y + height - end, width, height: end },
    center: { x: x + side, y: y + end, width: width - side * 2, height: height - end * 2 },
  };
}

/**
 * The drop zone the pointer is in: the center first, then left and right
 * before top and bottom, where they meet in a corner.
 * @param {ReturnType<typeof dropRegions>} regions
 * @param {number[]} pointer [x, y]
 * @returns {string} a DROP_ZONES value
 */
export function dropZone(regions, pointer) {
  if (frameHolds(regions.center, pointer)) return DROP_ZONES.CENTER;
  if (frameHolds(regions.left, pointer)) return DROP_ZONES.LEFT;
  if (frameHolds(regions.right, pointer)) return DROP_ZONES.RIGHT;
  if (frameHolds(regions.top, pointer)) return DROP_ZONES.TOP;
  if (frameHolds(regions.bottom, pointer)) return DROP_ZONES.BOTTOM;
  return DROP_ZONES.NONE;
}

/**
 * `value` rounded to the nearest multiple of `scale`, so a surface drawn at
 * that buffer scale lands on whole device pixels (Bug #224).
 * @param {number} value
 * @param {number} scale
 * @returns {number}
 */
export function alignToScale(value, scale) {
  return Math.round(value / scale) * scale;
}

/**
 * What to ask Mutter for to put a window at `rect`, and the frame size that
 * request gives. Mutter commits no size below the window's minimum, so it is
 * the committed size, not the requested one, that is kept in the work area. A
 * clamp moves the window and never shrinks it; one larger than the work area
 * goes to its top left, where its controls are in reach.
 *
 * A window whose minimum is above its slot is always moved into the work area.
 * `clamp` does it for any other rect that runs off the right or bottom
 * (forge-aydd), after the alignment, which can push an edge back out.
 * @param {Rect} rect
 * @param {object} limits
 * @param {{min_width: number, min_height: number} | null | undefined} limits.min
 *   the window's minimum frame size
 * @param {Rect | null | undefined} limits.workArea that of the monitor `rect` is on
 * @param {number} limits.scale the buffer scale to align to; 1 for none
 * @param {boolean} limits.clamp
 * @returns {Rect & {frameWidth: number, frameHeight: number}}
 */
export function placement(rect, { min, workArea, scale, clamp }) {
  const place = (start, size, minSize, areaStart, areaSize) => {
    const smallest = minSize ?? 0;
    if (workArea && smallest > size) {
      start = Math.max(areaStart, Math.min(start, areaStart + areaSize - smallest));
    }
    if (scale > 1) {
      start = alignToScale(start, scale);
      size = alignToScale(size, scale);
    }
    const frame = Math.max(size, smallest);
    if (workArea && clamp && start + frame > areaStart + areaSize) {
      start = Math.max(areaStart, areaStart + areaSize - frame);
    }
    return [start, size, frame];
  };
  const { x: left, width: across, y: top, height: down } = workArea ?? {};
  const [x, width, frameWidth] = place(rect.x, rect.width, min?.min_width, left, across);
  const [y, height, frameHeight] = place(rect.y, rect.height, min?.min_height, top, down);
  return { x, y, width, height, frameWidth, frameHeight };
}

/**
 * Where `inner` goes to sit in the middle of `outer`, rounded down to whole
 * pixels.
 * @param {Rect} outer
 * @param {{width: number, height: number}} inner
 * @returns {{x: number, y: number}}
 */
export function centre(outer, inner) {
  return {
    x: outer.x + Math.floor((outer.width - inner.width) / 2),
    y: outer.y + Math.floor((outer.height - inner.height) / 2),
  };
}
