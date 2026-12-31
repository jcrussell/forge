import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES, NODE_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  changeMonitors,
  createContainerNode,
  createWindowManagerFixture,
  createWindowNode,
} from "../mocks/helpers/index.js";
import { GrabOp, WindowType } from "../mocks/gnome/Meta.js";

vi.mock("resource:///org/gnome/shell/misc/config.js", () => ({ PACKAGE_VERSION: "49.0" }));

/**
 * forge-i7f3: a monitor node was known by its index, and Mutter gives the monitors new ones
 * when one comes or goes. With the first of two unplugged, the windows of the other were
 * moved one by one into the first's node: its split direction, tile order and sizes were lost.
 */
describe("a monitor that stays keeps its layout, whatever index it gets", () => {
  let ctx, wm, tree, windows;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: {
        display: {
          monitorCount: 2,
          monitorGeometries: [0, 1920, 3840].map((x) => ({ x, y: 0, width: 1920, height: 1080 })),
        },
        workspaceManager: { workspaceCount: 2 },
      },
    });
    ({ windowManager: wm, tree } = ctx);
    ctx.display.get_current_monitor.mockReturnValue(-1);
    wm._bindSignals();
    windows = {};
  });
  afterEach(() => {
    wm._removeSignals();
    ctx.cleanup();
  });

  /** The node of the monitor on `connector`, on workspace `ws`. */
  const node = (connector, ws = 0) => {
    const index = ctx.display._connectors.findIndex((c) => [c].flat().includes(connector));
    return tree.monitorNode(ctx.workspaces[ws], index);
  };
  const tile = (parent, id, percent, connector, ws) => {
    const { nodeWindow } = createWindowNode(tree, parent, {
      windowOverrides: {
        id,
        monitor: ctx.display._connectors.indexOf(connector),
        workspace: ctx.workspaces[ws],
      },
    });
    nodeWindow.percent = percent;
    windows[id] = nodeWindow;
  };

  /** A beside a column of B and C on DP-1; D over tabs of E and F on DP-2 */
  const fillFirst = (ws = 0, mark = "") => {
    const first = node("DP-1", ws);
    first.layout = LAYOUT_TYPES.HSPLIT;
    tile(first, `A${mark}`, 0.7, "DP-1", ws);
    const column = createContainerNode(first, LAYOUT_TYPES.VSPLIT);
    column.percent = 0.3;
    ["B", "C"].forEach((id) => tile(column, id + mark, 0.5, "DP-1", ws));
  };
  const fillSecond = (ws = 0, mark = "") => {
    const second = node("DP-2", ws);
    second.layout = LAYOUT_TYPES.VSPLIT;
    tile(second, `D${mark}`, 0.6, "DP-2", ws);
    const tabs = createContainerNode(second, LAYOUT_TYPES.TABBED);
    tabs.percent = 0.4;
    ["E", "F"].forEach((id) => tile(tabs, id + mark, 0.5, "DP-2", ws));
  };
  const FIRST = "H[A:0.7 V[B:0.5 C:0.5]:0.3]";
  const SECOND = "V[D:0.6 T[E:0.5 F:0.5]:0.4]";

  const text = (n, root = true) => {
    const share = root ? "" : `:${Number(n.percent.toFixed(2))}`;
    if (n.isWindow()) return n.nodeValue.get_id() + share;
    const kind = { HSPLIT: "H", VSPLIT: "V", TABBED: "T" }[n.layout];
    return `${kind}[${n.childNodes.map((c) => text(c, false)).join(" ")}]${share}`;
  };
  const layout = (connector, ws) => text(node(connector, ws));

  /** Each window's monitor afterwards, by connector; `order` is the order Mutter tells in. */
  const change = (connectors, places, order = Object.keys(places)) => {
    const indexOf = (c) => connectors.findIndex((names) => [names].flat().includes(c));
    changeMonitors(
      connectors,
      order.map((id) => [windows[id].nodeValue, indexOf(places[id])])
    );
    if (connectors.length === 0) return;
    expect(tree.verifyIntegrity()).toEqual([]);
    for (const { childNodes } of tree.childNodes)
      expect(childNodes.map((n) => n.monitorIndex)).toEqual(connectors.map((_, i) => i));
    for (const [id, connector] of Object.entries(places)) {
      const ws = windows[id].nodeValue.get_workspace().index();
      expect(node(connector, ws).contains(windows[id])).toBe(true);
    }
  };
  const on = (connector, ids = Object.keys(windows)) =>
    Object.fromEntries(ids.map((id) => [id, connector]));

  const permutations = (list) =>
    list.length < 2
      ? [list]
      : list.flatMap((x, i) => permutations(list.toSpliced(i, 1)).map((rest) => [x, ...rest]));

  it("in whichever order Mutter tells of the windows", () => {
    fillFirst();
    fillSecond();
    const orders = permutations(["A", "B", "D", "E", "F"]).map((o) => ["C", ...o]);
    for (const order of orders) {
      // The first monitor goes: its windows join the second's
      change(["DP-2"], on("DP-2"), order);
      expect(layout("DP-2")).toMatch(/^V\[D:[\d.]+ T\[E:0.5 F:0.5\]/);
      // ...and comes back, with its windows
      change(
        ["DP-1", "DP-2"],
        { ...on("DP-1", ["A", "B", "C"]), ...on("DP-2", ["D", "E", "F"]) },
        order
      );
      expect(layout("DP-2")).toBe(SECOND);
    }
  });

  it("with the first monitor empty", () => {
    fillSecond();
    change(["DP-2"], on("DP-2"));
    expect(layout("DP-2")).toBe(SECOND);
    change(["DP-1", "DP-2"], on("DP-2"));
    expect(layout("DP-2")).toBe(SECOND);
    expect(layout("DP-1")).toBe("H[]");
  });

  it("on every workspace", () => {
    fillSecond();
    fillFirst(1, "2");
    fillSecond(1, "2");
    change(["DP-2"], on("DP-2"));
    expect(layout("DP-2", 0)).toBe(SECOND);
    expect(layout("DP-2", 1)).toMatch(/^V\[D2:[\d.]+ T\[E2:0.5 F2:0.5\]/);
  });

  it("when the monitors swap indices, and when one comes in between", () => {
    fillFirst();
    fillSecond();
    const places = { ...on("DP-1", ["A", "B", "C"]), ...on("DP-2", ["D", "E", "F"]) };
    for (const connectors of [
      ["DP-2", "DP-1"],
      ["DP-1", "HDMI-1", "DP-2"],
      ["DP-1", "DP-2"],
    ]) {
      change(connectors, places);
      expect(layout("DP-1")).toBe(FIRST);
      expect(layout("DP-2")).toBe(SECOND);
    }
  });

  it("when every monitor goes and one comes back", () => {
    fillFirst();
    fillSecond();
    change([], on("none"));
    expect(tree.getNodeByType(NODE_TYPES.MONITOR)).toHaveLength(4);
    change(["DP-2"], on("DP-2"));
    expect(layout("DP-2")).toMatch(/^V\[D:[\d.]+ T\[E:0.5 F:0.5\]/);
  });

  it("when it mirrors another", () => {
    fillFirst();
    fillSecond();
    change([["DP-1", "DP-2"]], on("DP-1"));
    expect(layout("DP-1")).toMatch(/^H\[A:[\d.]+ V\[B:0.5 C:0.5\]/);
  });

  it("a layout whose monitor is gone moves whole to an empty one, and back", () => {
    fillFirst();
    node("DP-1").layout = LAYOUT_TYPES.VSPLIT;
    const whole = FIRST.replace("H", "V");
    change(["DP-2"], on("DP-2"));
    expect(layout("DP-2")).toBe(whole);
    change(["DP-1", "DP-2"], on("DP-1"));
    expect(layout("DP-1")).toBe(whole);
    // The one it was lent to splits to suit its own shape again
    expect(layout("DP-2")).toBe("H[]");
  });

  // The lid closes, the laptop leaves its dock with the lid open, and comes back
  const redock = (lent, between = () => {}) => {
    ["A", "B"].forEach((id) => tile(node("DP-1"), id, 0.5, "DP-1", 0));
    fillSecond();
    node("DP-2").layout = lent;
    change(["DP-2"], on("DP-2"));
    change(["DP-1"], on("DP-1"));
    expect(node("DP-1").layout).toBe(lent);
    between();
    change(["DP-1", "DP-2"], { ...on("DP-1", ["A", "B"]), ...on("DP-2", ["D", "E", "F"]) });
  };

  it("a lent layout goes back with the windows of its monitor when others stay", () => {
    redock(LAYOUT_TYPES.VSPLIT);
    expect(layout("DP-1")).toMatch(/^H\[A:[\d.]+ B:/);
    expect(layout("DP-2")).toMatch(/^V\[D:[\d.]+ T\[E:0.5 F:0.5\]/);
  });

  it("a layout the user gave the monitor since stays there", () => {
    redock(LAYOUT_TYPES.TABBED, () => (node("DP-1").layout = LAYOUT_TYPES.VSPLIT));
    expect(node("DP-1").layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(node("DP-2").layout).toBe(LAYOUT_TYPES.HSPLIT);
  });

  it("a floating window on it does not keep a monitor on the layout lent to it", () => {
    fillFirst();
    node("DP-1").layout = LAYOUT_TYPES.VSPLIT;
    tile(node("DP-2"), "float", 0, "DP-2", 0);
    windows.float.nodeValue._window_type = WindowType.DIALOG;
    windows.float.mode = WINDOW_MODES.FLOAT;
    change(["DP-2"], on("DP-2"));
    expect(node("DP-2").layout).toBe(LAYOUT_TYPES.VSPLIT);
    change(["DP-1", "DP-2"], { ...on("DP-1"), float: "DP-2" });
    expect(node("DP-2").layout).toBe(LAYOUT_TYPES.HSPLIT);
  });

  it("a monitor emptied by two that come back splits to suit its shape again", () => {
    change(["DP-2", "DP-1", "DP-3"], {});
    fillFirst();
    node("DP-1").layout = LAYOUT_TYPES.TABBED;
    change(["DP-2"], on("DP-2"));
    expect(node("DP-2").layout).toBe(LAYOUT_TYPES.TABBED);
    change(["DP-1", "DP-2", "DP-3"], { A: "DP-1", B: "DP-1", C: "DP-3" });
    expect(layout("DP-2")).toBe("H[]");
  });

  it("with every window on it minimized", () => {
    fillFirst();
    fillSecond();
    ["D", "E", "F"].forEach((id) => (windows[id].nodeValue.minimized = true));
    change(["DP-2"], on("DP-2"));
    expect(layout("DP-2")).toMatch(/^V\[D:/);
  });

  it("with a tile of it being dragged", () => {
    fillSecond();
    const drag = windows.D.nodeValue;
    wm._handleGrabOpBegin(ctx.display, drag, GrabOp.MOVING_UNCONSTRAINED);
    change(["DP-2"], on("DP-2"));
    wm._handleGrabOpEnd(ctx.display, drag, GrabOp.MOVING_UNCONSTRAINED);
    expect(layout("DP-2")).toBe(SECOND);
  });

  it("with tiling off, a window that comes to a monitor set not to tile is pinned", () => {
    fillFirst();
    ctx.settings.set_boolean("tiling-mode-enabled", false);
    ctx.settings.set_boolean("float-always-on-top-enabled", true);
    ctx.settings.set_string("monitor-skip-tile", "1");
    const { nodeValue: a } = windows.A;
    change(["DP-1", "DP-2"], { ...on("DP-1"), A: "DP-2" });
    expect(a.is_above()).toBe(true);
    change(["DP-1", "DP-2"], on("DP-1"));
    expect(a.is_above()).toBe(false);
  });

  it("windows are tracked again after the change", () => {
    fillFirst();
    change(["DP-1", "DP-2"], on("DP-1"));
    windows.A.nodeValue.move_to_monitor(1);
    expect(node("DP-2").contains(windows.A)).toBe(true);
  });

  it("disabling Forge drops the handlers", () => {
    const manager = global.backend.get_monitor_manager();
    expect(manager.hasHandlers("monitors-changing")).toBe(true);
    wm._removeSignals();
    expect(manager.hasHandlers("monitors-changing")).toBe(false);
    expect(manager.hasHandlers("monitors-changed")).toBe(false);
  });

  it("no node is left of a monitor that went", () => {
    fillSecond();
    const bins = () => tree.getNodeByType(NODE_TYPES.MONITOR).map((n) => n.actorBin);
    const before = bins();
    change(["DP-2"], on("DP-2"));
    expect(before.filter((bin) => ctx.windowGroup.contains(bin))).toEqual(bins());
  });
});
