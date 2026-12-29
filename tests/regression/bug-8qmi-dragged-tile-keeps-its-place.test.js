import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createContainerNode,
  createWindowManagerFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
  setPointer,
} from "../mocks/helpers/index.js";
import { GrabOp, Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-8qmi, forge-zplh, forge-s2zy: during a tile drag the dragged window's node
 * followed Mutter to each monitor and workspace the window was over, and the drop, the
 * swap or Escape then worked from there. Escape on the other monitor had already taken
 * the window out of its group, a swap drop swapped within the other monitor, and a
 * workspace switch in mid-drag dropped it on a window of the workspace left behind.
 *
 * The grab keeps the node where it was until it lets go (WindowManager._homeOf): a drop places
 * it, and otherwise it goes home to the monitor and workspace its window is on then.
 */
describe("a dragged tile keeps its place in the tree until the grab lets go", () => {
  const W = 1920;
  let ctx, wm, mon0, mon1, a, group, b, c, p;

  const tile = (parent, id, monitor, x, width) =>
    createWindowNode(ctx.tree, parent, {
      windowOverrides: {
        id,
        monitor,
        workspace: ctx.workspaces[0],
        rect: new Rectangle({ x, y: 0, width, height: 1080 }),
      },
    }).nodeWindow;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "auto-exit-tabbed": true },
      globals: { display: { monitorCount: 2 }, workspaceManager: { workspaceCount: 2 } },
    });
    ctx.extension.keybindings = { allowDragDropTile: () => true };
    ctx.display.get_current_monitor.mockImplementation(() =>
      global.get_pointer()[0] >= W ? 1 : 0
    );
    wm = ctx.windowManager;
    mon0 = getWorkspaceAndMonitor(ctx, 0, 0).monitor;
    mon1 = getWorkspaceAndMonitor(ctx, 0, 1).monitor;
    mon0.layout = mon1.layout = LAYOUT_TYPES.HSPLIT;
    a = tile(mon0, "A", 0, 0, 960);
    group = createContainerNode(mon0, LAYOUT_TYPES.TABBED);
    b = tile(group, "B", 0, 960, 960);
    c = tile(group, "C", 0, 960, 960);
    p = tile(mon1, "P", 1, W, W);
    ctx.display.get_focus_window.mockReturnValue(c.nodeValue);
  });

  afterEach(() => ctx.cleanup());

  /** A node as text: `[A T[B C]]`. Nodes themselves are too deep for a failed diff. */
  const text = (node) =>
    node.isWindow()
      ? node.nodeValue.get_id()
      : `${node.isTabbed() ? "T" : ""}[${node.childNodes.map(text).join(" ")}]`;

  const begin = (node) => {
    const { x, y } = node.nodeValue.get_frame_rect();
    setPointer(x + 10, y + 10);
    wm._handleGrabOpBegin(ctx.display, node.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
  };

  /** Mutter moves the window with the pointer, and to the monitor it is on by then. */
  const moveTo = (node, x, y) => {
    setPointer(x, y);
    node.nodeValue.move_frame(true, x - 100, y - 10);
    toMonitor(node, x >= W ? 1 : 0);
    wm.updateMetaPositionSize(node.nodeValue, "position-changed");
  };

  const toMonitor = (node, index) => {
    if (node.nodeValue.get_monitor() === index) return;
    node.nodeValue._monitor = index;
    wm.updateMetaWorkspaceMonitor("window-entered-monitor", index, node.nodeValue);
    wm.trackCurrentMonWs();
  };

  const end = (node) =>
    wm._handleGrabOpEnd(ctx.display, node.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

  it("Escape on the other monitor leaves the group as it was (forge-8qmi)", () => {
    begin(c);
    moveTo(c, W + 900, 500);
    expect(text(mon0)).toBe("[A T[B C]]");
    c.nodeValue.move_frame(true, 960, 0);
    toMonitor(c, 0);
    end(c);

    expect(text(mon0)).toBe("[A T[B C]]");
    expect(text(mon1)).toBe("[P]");
  });

  it("a swap drop on the other monitor trades the two windows (forge-zplh)", () => {
    ctx.settings.set_string("dnd-center-layout", "swap");
    begin(a);
    moveTo(a, W + 960, 540);
    end(a);

    expect(text(mon0)).toBe("[P T[B C]]");
    expect(text(mon1)).toBe("[A]");
  });

  it("released over no window of the other monitor, it goes there", () => {
    ctx.tree.removeNode(p);
    begin(c);
    moveTo(c, W + 900, 500);
    end(c);

    expect(text(mon1)).toBe("[C]");
    expect(text(mon0)).toBe("[A [B]]");
  });

  it.each([
    ["before", 850, 0],
    ["after", 10, 1],
  ])("drops where the preview shows, the pointer over the edge %s the window", (_, grip, index) => {
    const x = index ? W + 60 : W + 100;
    ctx.tree.detach(b);
    begin(c);
    if (index) {
      setPointer(W - 60, 500);
      c.nodeValue.move_frame(true, W - 60 - grip, 490);
      toMonitor(c, 1);
    }
    setPointer(x, 500);
    c.nodeValue.move_frame(true, x - grip, 490);
    wm.updateMetaPositionSize(c.nodeValue, "position-changed");
    expect(c.nodeValue.get_monitor()).toBe(index);
    expect(wm.grab.target?.nodeValue.get_id()).toBe("P");
    expect(wm.grab.preview?.visible).toBe(true);
    end(c);

    expect(text(mon1)).toBe("[C P]");
  });

  it("previews the drop on a window that opened in mid-drag, as it lands there", () => {
    begin(c);
    const d = tile(mon0, "D", 0, 0, 480);
    a.nodeValue.move_frame(true, 480, 0);
    moveTo(c, 100, 500);
    expect(wm.grab.target?.nodeValue.get_id()).toBe("D");
    expect(wm.grab.preview?.visible).toBe(true);
    end(c);

    expect(text(mon0)).toBe("[A [B] C D]");
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  /** Mutter puts the window back where the drag began, and ends the grab. */
  const escape = (node, x, monitor) => {
    node.nodeValue.move_frame(true, x, 0);
    toMonitor(node, monitor);
    end(node);
  };

  describe("a tile that stops being one in mid-drag goes home when the grab ends (forge-uiv4)", () => {
    beforeEach(() => {
      begin(c);
      moveTo(c, W + 900, 500);
      wm.grab.untiled(c.nodeValue);
    });

    it("to where its window is", () => {
      end(c);
      expect(mon1.contains(c)).toBe(true);
    });

    it("to its place in the group after Escape", () => {
      escape(c, 960, 0);
      expect(text(mon0)).toBe("[A T[B C]]");
    });
  });

  // What another window does in mid-drag has the same end with the drag, once Escape
  // ends it, as without
  describe.each([
    ["during a drag that Escape ends", true],
    ["with no drag", false],
  ])("%s", (_, drag) => {
    const during = (node, over, x, monitor, change) => {
      if (drag) begin(node);
      if (drag) moveTo(node, ...over);
      change();
      if (drag) escape(node, x, monitor);
    };
    const send = (node, monitor) => toMonitor(node, monitor);

    it("a group stays where the dragged tab is when another tab leaves (forge-uiv4, forge-aijz)", () => {
      const g = tile(group, "G", 0, 960, 960);
      during(c, [W + 900, 500], 960, 0, () => send(g, 1));
      expect(text(mon0)).toBe("[A T[B C]]");
      expect(text(mon1)).toBe("[P G]");
    });

    it("a sibling that moves does not take the dragged tile's place along (forge-aijz)", () => {
      ctx.tree.detach(a);
      const v = createContainerNode(mon0, LAYOUT_TYPES.VSPLIT);
      const d = tile(v, "D", 0, 0, 960);
      const e = tile(v, "E", 0, 0, 960);
      during(d, [W + 900, 500], 0, 0, () => send(e, 1));
      expect(text(mon0)).toBe("[T[B C] [D]]");
      expect(text(mon1)).toBe("[P E]");
    });

    it("a monitor keeps its split when a window joins its only tile (forge-iow6)", () => {
      mon1.layout = LAYOUT_TYPES.VSPLIT;
      const z = tile(getWorkspaceAndMonitor(ctx, 1, 1).monitor, "Z", 1, W, W);
      z.nodeValue._workspace = ctx.workspaces[1];
      during(p, [W + 200, 900], W, 1, () => {
        z.nodeValue.change_workspace(ctx.workspaces[0]);
        wm._reconcileWindowHomes();
      });
      expect(`${text(mon1)} ${mon1.layout}`).toBe("[P Z] VSPLIT");
    });

    it("a window that joins a tile with an uneven share gets a fair one (forge-iow6)", () => {
      ctx.tree.detach(group);
      a.percent = 0.75;
      p.percent = 0.5;
      tile(mon1, "Q", 1, W, W).percent = 0.5;
      during(a, [W + 900, 500], 0, 0, () => send(p, 0));
      expect(text(mon0)).toBe("[A P]");
      expect(a.percent ?? 0.5).toBeCloseTo(0.5);
      expect(p.percent ?? 0.5).toBeCloseTo(0.5);
    });
  });

  describe("workspaces only on the primary monitor: its windows go along with a switch", () => {
    /** Forge is told of the switch; every window on monitor 1 is on all workspaces. */
    const switchTo1 = () => {
      ctx.workspaceManager.get_active_workspace.mockReturnValue(ctx.workspaces[1]);
      ctx.workspaceManager.get_active_workspace_index.mockReturnValue(1);
      wm._rehomeStickyWindows();
      wm._reconcileWindowHomes();
      wm.trackCurrentMonWs();
    };
    const sticky = (node, on) => {
      node.nodeValue.on_all_workspaces = on;
      node.nodeValue.is_on_all_workspaces = () => on;
      if (on) node.nodeValue.get_workspace = () => ctx.workspaceManager.get_active_workspace();
    };
    let q, r, elsewhere;

    beforeEach(() => {
      elsewhere = getWorkspaceAndMonitor(ctx, 1, 1).monitor;
      mon1.layout = LAYOUT_TYPES.VSPLIT;
      elsewhere.layout = LAYOUT_TYPES.HSPLIT;
      const tabs = createContainerNode(mon1, LAYOUT_TYPES.TABBED);
      q = tile(tabs, "Q", 1, W, W);
      r = tile(tabs, "R", 1, W, W);
      [p, q, r].forEach((node) => sticky(node, true));
    });

    it.each([
      ["a tab", () => q, "[P T[Q R]]"],
      ["a tile beside a group", () => p, "[P T[Q R]]"],
    ])("while %s is dragged to the primary, the layout moves whole", (_, dragged, layout) => {
      const node = dragged();
      begin(node);
      moveTo(node, 300, 900);
      sticky(node, false);
      node.nodeValue.get_workspace = () => ctx.workspaceManager.get_active_workspace();
      switchTo1();
      expect(`${text(elsewhere)} ${elsewhere.layout}`).toBe(`${layout} VSPLIT`);

      node.nodeValue.move_frame(true, W, 0);
      sticky(node, true);
      toMonitor(node, 1);
      end(node);
      expect(text(elsewhere)).toBe(layout);
      expect(ctx.tree.verifyIntegrity()).toEqual([]);
    });

    it.each([true, false])("a window that opens after it joins the tile (drag: %s)", (drag) => {
      ctx.tree.detach(q.parentNode);
      if (drag) begin(p);
      if (drag) moveTo(p, W + 900, 500);
      switchTo1();
      const n = tile(elsewhere, "N", 1, W, W);
      sticky(n, true);
      if (drag) escape(p, W, 1);

      expect(`${text(elsewhere)} ${elsewhere.layout}`).toBe("[P N] VSPLIT");
    });

    it("the switch is told before the dragged window comes along", () => {
      begin(p);
      moveTo(p, 300, 900);
      sticky(p, false);
      p.nodeValue.get_workspace = () => ctx.workspaces[0];
      switchTo1();

      expect(text(elsewhere)).toBe("[P T[Q R]]");
    });

    it("focus still enters the monitor where it was last", () => {
      const z = tile(getWorkspaceAndMonitor(ctx, 1, 0).monitor, "Z", 0, 0, W);
      z.nodeValue._workspace = ctx.workspaces[1];
      ctx.tree.rememberShownWindow(r);
      switchTo1();
      expect(ctx.tree._selectFocusWindow(elsewhere, false)?.nodeValue.get_id()).toBe("R");
    });
  });

  it("a neighbour that leaves alone does not take the dragged tile along", () => {
    begin(b);
    moveTo(b, 1200, 500);
    c.nodeValue.change_workspace(ctx.workspaces[1]);
    wm._reconcileWindowHomes();
    b.nodeValue.move_frame(true, 960, 0);
    end(b);

    expect(text(mon0)).toBe("[A [B]]");
    expect(text(getWorkspaceAndMonitor(ctx, 1, 0).monitor)).toBe("[C]");
  });

  it("closed over the other monitor, it takes no space there while it closes", () => {
    const activated = [];
    for (const node of [a, b, p])
      node.nodeValue.activate = () => activated.push(node.nodeValue.get_id());
    begin(c);
    moveTo(c, W + 900, 500);
    wm._bindWindowSignals(c.nodeValue, c.nodeValue.get_compositor_private());
    c.nodeValue.emit("unmanaging", c.nodeValue);
    expect(activated).toEqual(["P"]);
    c.nodeValue.get_workspace = () => null;
    c.nodeValue.emit("unmanaged", c.nodeValue);

    expect(text(mon1)).toBe("[P]");
    expect(wm.grab.preview).toBe(null);
    expect(ctx.tree.dragged).toBe(null);
  });

  it.each([false, true])(
    "closed over the other monitor, untiled %s, it gives the focus there",
    (untiled) => {
      begin(c);
      moveTo(c, W + 900, 500);
      if (untiled) wm.grab.untiled(c.nodeValue);

      const { siblings } = wm._captureFocusRestore(c);

      expect(siblings.map((node) => node.nodeValue.get_id())).toEqual(["P"]);
    }
  );

  it("closed on another workspace, it gives the focus to a window there", () => {
    const z = tile(getWorkspaceAndMonitor(ctx, 1, 0).monitor, "Z", 0, 0, W);
    z.nodeValue._workspace = ctx.workspaces[1];
    const activated = [];
    for (const node of [a, b, z])
      node.nodeValue.activate = () => activated.push(node.nodeValue.get_id());
    begin(c);
    moveTo(c, 200, 900);
    c.nodeValue.change_workspace(ctx.workspaces[1]);
    ctx.workspaceManager.get_active_workspace.mockReturnValue(ctx.workspaces[1]);
    wm._reconcileWindowHomes();
    wm._bindWindowSignals(c.nodeValue, c.nodeValue.get_compositor_private());
    c.nodeValue.emit("unmanaging", c.nodeValue);
    expect(activated).toEqual(["Z"]);
  });

  describe("a workspace switch in mid-drag (forge-s2zy)", () => {
    const elsewhere = () => getWorkspaceAndMonitor(ctx, 1, 0).monitor;
    /** Mutter carries the dragged window along (workspace.c) and Forge reconciles in an idle. */
    const switchTo1 = (node) => {
      node.nodeValue.change_workspace(ctx.workspaces[1]);
      ctx.workspaceManager.get_active_workspace.mockReturnValue(ctx.workspaces[1]);
      wm._reconcileWindowHomes();
      wm.trackCurrentMonWs();
    };

    it("releases onto the workspace shown, not onto a window left behind", () => {
      begin(c);
      moveTo(c, 200, 900);
      expect(wm.grab.target?.nodeValue.get_id()).toBe("A");
      switchTo1(c);
      expect(text(mon0)).toBe("[A T[B C]]");
      end(c);

      expect(text(elsewhere())).toBe("[C]");
      expect(text(mon0)).toBe("[A [B]]");
    });

    it("Escape after it still takes the window along: Mutter does not move it back", () => {
      begin(c);
      moveTo(c, 200, 900);
      switchTo1(c);
      c.nodeValue.move_frame(true, 960, 0);
      end(c);

      expect(text(elsewhere())).toBe("[C]");
    });

    it("a target sent to another workspace is one no more", () => {
      begin(c);
      moveTo(c, 200, 900);
      a.nodeValue.change_workspace(ctx.workspaces[1]);
      wm._reconcileWindowHomes();
      end(c);

      expect(text(elsewhere())).toBe("[A]");
      expect(mon0.contains(c)).toBe(true);
    });

    it("a workspace removed with the dragged tile's node does not take it along", () => {
      wm._bindSignals();
      begin(c);
      switchTo1(c);
      // What the mock relocates; the switch has taken the dragged window along
      ctx.workspaces[0]._windows = [a, b, p].map((node) => node.nodeValue);
      ctx.workspaces[1]._windows = [c.nodeValue];
      ctx.workspaceManager.remove_workspace(ctx.workspaces[0]);
      expect(ctx.tree.childNodes.length).toBe(1);
      expect(ctx.tree.findNode(c.nodeValue) === c).toBe(true);
      end(c);
      expect(ctx.tree.findNode(c.nodeValue) === c).toBe(true);
      expect(ctx.tree.verifyIntegrity()).toEqual([]);
    });
  });
});
