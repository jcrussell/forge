import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Node, NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { Bin } from "../mocks/gnome/St.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * forge-ue92: _grabCleanup cleared the tabbed/stacked ancestor initRect snapshots
 * by re-walking focusNodeWindow.parentNode — the POST-reparent chain.
 *
 * _handleGrabOpEnd reparents the dragged node (moveWindowToPointer) BEFORE
 * _grabCleanup runs, so when a tab is dragged OUT of its container the original
 * container is no longer on the parentNode chain and never gets its stale
 * initRect cleared. The next tab resize inside that container then anchors on the
 * pre-drag rect (container.initRect || container.rect) and jumps, and the jump is
 * baked in by the shares the resize sets.
 *
 * Fix: record the exact ancestors snapshotted at grab-begin and clear those in
 * cleanup, independent of any reparent. The snapshots now live in the grab
 * (pairInitRects, keyed by node), taken when the resize first reaches a node;
 * release() drops them whole.
 */
describe("forge-ue92: the grab's release clears the pre-reparent container snapshot", () => {
  let ctx;

  // The grab keeps the containers' snapshots, keyed by the container, until it lets go
  const snapshotOf = (container) => ctx.windowManager.grab.pairInitRects?.get(container) ?? null;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    global.Meta = { ...(global.Meta || {}), GrabOp };
  });

  afterEach(() => {
    ctx.cleanup();
    delete global.Meta;
  });

  function buildTabbedWithTwoTabs() {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    monitor.rect = { x: 0, y: 0, width: 900, height: 600 };

    const container = new Node(NODE_TYPES.CON, new Bin());
    container.settings = ctx.tree.settings;
    container.layout = LAYOUT_TYPES.TABBED;
    container.percent = 0.5;
    container.rect = { x: 0, y: 0, width: 450, height: 600 };
    monitor.appendChild(container);

    const winA = createMockWindow({
      id: 4001,
      title: "A",
      allows_resize: true,
      workspace: ctx.workspaces[0],
    });
    const winB = createMockWindow({
      id: 4002,
      title: "B",
      allows_resize: true,
      workspace: ctx.workspaces[0],
    });
    const nodeA = new Node(NODE_TYPES.WINDOW, winA);
    const nodeB = new Node(NODE_TYPES.WINDOW, winB);
    nodeA.settings = ctx.tree.settings;
    nodeB.settings = ctx.tree.settings;
    nodeA.mode = WINDOW_MODES.TILE;
    nodeB.mode = WINDOW_MODES.TILE;
    nodeA.rect = { x: 0, y: 0, width: 450, height: 600 };
    nodeB.rect = { x: 0, y: 0, width: 450, height: 600 };
    container.appendChild(nodeA);
    container.appendChild(nodeB);

    // The group's neighbour across the edge
    const nodeC = new Node(NODE_TYPES.WINDOW, createMockWindow({ id: 4003, title: "C" }));
    nodeC.settings = ctx.tree.settings;
    nodeC.mode = WINDOW_MODES.TILE;
    nodeC.percent = 0.5;
    nodeC.rect = { x: 450, y: 0, width: 450, height: 600 };
    monitor.appendChild(nodeC);

    return { monitor, container, nodeA, nodeB, winA };
  }

  // Grab tab A's right edge and move it: the resize reaches the container
  function resizeTab(nodeA, winA) {
    ctx.windowManager._handleGrabOpBegin(ctx.display, winA, GrabOp.RESIZING_E);
    expect(ctx.windowManager._handleResizing(nodeA)).toBe(true);
  }

  it("clears the original container's initRect after a tab is dragged out", () => {
    const { monitor, container, nodeA, winA } = buildTabbedWithTwoTabs();
    ctx.display.get_focus_window.mockReturnValue(winA);

    // Grab begins while nodeA is still inside the tabbed container.
    resizeTab(nodeA, winA);
    expect(snapshotOf(container)).toBeTruthy(); // container was snapshotted

    // The drag reparents nodeA OUT of the container (what moveWindowToPointer does
    // at grab end, before the grab lets go).
    ctx.tree.detach(nodeA);
    ctx.tree.attach(nodeA, monitor);
    expect(nodeA.parentNode).toBe(monitor);

    ctx.windowManager.grab.release();

    // The now-detached container's stale snapshot must still be cleared.
    expect(snapshotOf(container)).toBeNull();
  });

  it("still clears the container snapshot on a plain in-place resize (no regression)", () => {
    const { container, nodeA, winA } = buildTabbedWithTwoTabs();
    ctx.display.get_focus_window.mockReturnValue(winA);

    resizeTab(nodeA, winA);
    expect(snapshotOf(container)).toBeTruthy();

    // No reparent this time — cleanup on the still-nested node.
    ctx.windowManager.grab.release();

    expect(snapshotOf(container)).toBeNull();
  });
});
