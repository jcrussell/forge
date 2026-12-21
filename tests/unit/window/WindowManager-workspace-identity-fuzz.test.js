import { describe, it, expect, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import { createMockWindow, createWindowManagerFixture } from "../../mocks/helpers/index.js";
import { Bin } from "../../mocks/gnome/St.js";

/**
 * Seeded sessions that add, remove and reorder workspaces (forge-l1qb.9).
 *
 * Mutter renumbers workspaces on a removal or reorder without a per-window
 * signal, so the tree must find each workspace's node by its Meta.Workspace,
 * never by index. Each session builds windows, some grouped, on several
 * workspaces and two monitors, binds the window manager's real signal
 * handlers, then drives the mock workspace manager, which emits Mutter's
 * signals in Mutter's order. After every step:
 *  - every window sits under the node of the Meta.Workspace and monitor it
 *    reports;
 *  - verifyIntegrity reports nothing, workspace-sync and monitor-children
 *    included (share-sum aside: the stubbed render settles shares);
 *  - an append or reorder keeps every existing workspace's node and subtree;
 *  - the workspace-skip-tile mark stays on the workspace it was set on.
 * A failing seed is printed so the session replays.
 */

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

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

const SEEDS = Array.from({ length: 100 }, (_, i) => 0x1e9b_0000 + i * 0x9e37);
const STEPS = 30;
const MONITORS = 2;

/** Types, layouts, percents and windows of a subtree, to compare before and after */
function shape(node) {
  return {
    type: node.nodeType,
    layout: node.layout,
    percent: node.percent,
    window: node.isWindow() ? node.nodeValue.get_id() : undefined,
    children: node.childNodes.map(shape),
  };
}

function runSession(seed) {
  const rng = mulberry32(seed);
  const ctx = createWindowManagerFixture({
    globals: {
      display: { monitorCount: MONITORS },
      workspaceManager: { workspaceCount: randInt(rng, 2, 4), activeWorkspaceIndex: 0 },
    },
  });
  const { tree, windowManager: wm, workspaceManager: wsManager, workspaces } = ctx;
  vi.spyOn(wm, "renderTree").mockImplementation(() => {});
  const failures = [];
  const check = (msg, ok) => ok || failures.push(msg);

  let created = 0;
  function addWindows(workspace) {
    for (let mi = 0; mi < MONITORS; mi++) {
      const monitor = tree.monitorNode(workspace, mi);
      monitor.layout = pick(rng, [LAYOUT_TYPES.HSPLIT, LAYOUT_TYPES.VSPLIT]);
      const grouped = rng() < 0.5;
      let parent = monitor;
      if (grouped) {
        parent = tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
        parent.layout = pick(rng, [LAYOUT_TYPES.TABBED, LAYOUT_TYPES.STACKED, LAYOUT_TYPES.VSPLIT]);
      }
      for (let i = randInt(rng, grouped ? 2 : 0, 3); i > 0; i--) {
        const metaWindow = createMockWindow({ id: `w${++created}`, workspace, monitor: mi });
        workspace._windows.push(metaWindow);
        const node = tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
        node.mode = WINDOW_MODES.TILE;
        node.percent = rng();
      }
    }
  }

  try {
    workspaces.forEach(addWindows);
    // A non-tiling mark on one workspace, by index as GSettings stores it
    let marked = pick(rng, workspaces);
    ctx.settings.set_string("workspace-skip-tile", `${marked.index()}`);
    wm._bindSignals();

    for (let step = 0; step < STEPS && failures.length === 0; step++) {
      const at = `seed ${seed} step ${step}`;
      const before = new Map(tree.childNodes.map((n) => [n, JSON.stringify(shape(n))]));
      const kind = pick(rng, ["append", "remove", "reorder", "reorder"]);
      if (kind === "append" && workspaces.length < 6) {
        const workspace = wsManager.append_new_workspace(rng() < 0.5, 0);
        addWindows(workspace);
      } else if (kind === "remove" && workspaces.length > 1) {
        const workspace = pick(rng, workspaces);
        if (workspace === marked) marked = null;
        wsManager.remove_workspace(workspace, 0);
      } else if (kind === "reorder") {
        wsManager.reorder_workspace(pick(rng, workspaces), randInt(rng, 0, workspaces.length - 1));
        for (const [node, was] of before) {
          check(
            `${at}: reorder changed a workspace's subtree`,
            JSON.stringify(shape(node)) === was
          );
        }
      }

      for (const [node] of before) {
        if (!workspaces.includes(node.nodeValue)) continue;
        check(`${at}: a workspace lost its node`, tree.workspaceNode(node.nodeValue) === node);
      }
      for (const wNode of tree.getNodeByType(NODE_TYPES.WINDOW)) {
        const metaWindow = wNode.nodeValue;
        const wsNode = tree.findParent(wNode, NODE_TYPES.WORKSPACE);
        check(
          `${at}: ${metaWindow.get_id()} is not under its workspace's node`,
          wsNode?.nodeValue === metaWindow.get_workspace()
        );
        check(
          `${at}: ${metaWindow.get_id()} is not under its monitor's node`,
          tree.findAncestorMonitor(wNode)?.monitorIndex === metaWindow.get_monitor()
        );
      }
      // The shares of windows that moved workspace are the render's to settle,
      // and the render is stubbed here (Tree-operations-property checks them)
      const violations = tree.verifyIntegrity().filter((v) => v.rule !== "share-sum");
      check(`${at}: ${violations.map((v) => `${v.rule} @ ${v.node}`)}`, violations.length === 0);
      check(
        `${at}: workspace-skip-tile left its workspace`,
        ctx.settings.get_string("workspace-skip-tile") === (marked ? `${marked.index()}` : "")
      );
    }
  } finally {
    ctx.cleanup();
  }
  return failures;
}

describe("WindowManager - workspace identity through add, remove and reorder", () => {
  it.each(SEEDS)("seed %i keeps every window under its workspace's node", (seed) => {
    expect(runSession(seed)).toEqual([]);
  });
});
