import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { Bin } from "../mocks/gnome/St.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-dm2a: floating or re-tiling a window (the float toggle), and
 * minimizing or unminimizing one, reset every sibling's split share to equal, so
 * the sizes the user gave the other windows were lost. Closing a window and
 * opening one already keep the proportions (redistributeSiblingPercent,
 * insertChildPercent).
 *
 * Fix: a window a rule floats (the float toggle, a window rule, Always on Top)
 * or that minimizes gives up its share (Tree.dropShare), and takes one when it
 * tiles again (Tree.takeShare), in processFloats, which every render runs.
 * Windows that tile again together each take an equal share; a window floated
 * only while its title or class is missing gets its own share back.
 */
describe("Bug forge-dm2a: a window that floats or minimizes keeps its siblings' shares", () => {
  const FLOAT_ACTION = { name: "FloatToggle", x: "center", y: "center", width: 0.65, height: 0.75 };
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    // A render decides every window's mode first (processFloats)
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() =>
      ctx.windowManager.processFloats()
    );
    vi.spyOn(ctx.windowManager, "move").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  // A, B, C tiled in a container; A:B is 3:2 and C holds 0.2
  function buildABC() {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const con = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
    con.layout = LAYOUT_TYPES.HSPLIT;
    const [a, b, c] = [0.48, 0.32, 0.2].map((percent) => {
      const win = createMockWindow({
        wm_class: "App",
        allows_resize: true,
        workspace: ctx.workspaces[0],
      });
      win.get_wm_class = () => `App${percent}`;
      const node = ctx.tree.createNode(con.nodeValue, NODE_TYPES.WINDOW, win);
      node.mode = WINDOW_MODES.TILE;
      node.percent = percent;
      return node;
    });
    return { con, a, b, c };
  }

  it("floating and tiling C again keeps A:B", () => {
    const { a, b, c } = buildABC();
    ctx.display.get_focus_window.mockReturnValue(c.nodeValue);

    ctx.windowManager.command(FLOAT_ACTION);
    expect(c.isFloat()).toBe(true);
    expect(c.percent).toBe(0);
    expect(a.percent / b.percent).toBeCloseTo(1.5);
    expect(a.percent + b.percent).toBeCloseTo(1);

    ctx.windowManager.command(FLOAT_ACTION);
    expect(c.isFloat()).toBe(false);
    expect(c.percent).toBeCloseTo(1 / 3);
    expect(a.percent / b.percent).toBeCloseTo(1.5);
    expect(a.percent + b.percent + c.percent).toBeCloseTo(1);
  });

  it("a container's last tile floating hands its share to its siblings and takes it back", () => {
    // con (0.6) sits beside a window D (0.4) in an outer container; con holds only C
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const outer = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
    outer.layout = LAYOUT_TYPES.HSPLIT;
    const con = ctx.tree.createNode(outer.nodeValue, NODE_TYPES.CON, new Bin());
    con.layout = LAYOUT_TYPES.VSPLIT;
    const [c, d] = [con, outer].map((parent) => {
      const win = createMockWindow({ wm_class: "App", allows_resize: true });
      const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, win);
      node.mode = WINDOW_MODES.TILE;
      return node;
    });
    con.percent = 0.6;
    d.percent = 0.4;
    c.percent = 1;
    ctx.display.get_focus_window.mockReturnValue(c.nodeValue);

    ctx.windowManager.command(FLOAT_ACTION);
    expect(con.percent).toBe(0);
    expect(d.percent).toBeCloseTo(1);

    ctx.windowManager.command(FLOAT_ACTION);
    expect(con.percent).toBeCloseTo(0.5);
    expect(d.percent).toBeCloseTo(0.5);
  });

  it("minimizing and unminimizing B keeps A:C", () => {
    const { a, b, c } = buildABC();

    b.nodeValue.minimized = true;
    ctx.windowManager._onMinimizeChange("minimize", { metaWindow: b.nodeValue });
    expect(b.percent).toBe(0);
    expect(a.percent / c.percent).toBeCloseTo(2.4);
    expect(a.percent + c.percent).toBeCloseTo(1);

    b.nodeValue.minimized = false;
    ctx.windowManager._onMinimizeChange("unminimize", { metaWindow: b.nodeValue });
    expect(b.percent).toBeCloseTo(1 / 3);
    expect(a.percent / c.percent).toBeCloseTo(2.4);
    expect(a.percent + b.percent + c.percent).toBeCloseTo(1);
  });

  it("a window rule floating C gives up its share and C takes one when it tiles", () => {
    const { a, b, c } = buildABC();
    const setOverrides = (overrides) => {
      ctx.configMgr.windowProps = { overrides };
      ctx.windowManager.windowProps = ctx.configMgr.windowProps;
    };

    setOverrides([{ wmClass: c.nodeValue.get_wm_class(), mode: "float" }]);
    ctx.windowManager.processFloats();
    expect(c.isFloat()).toBe(true);
    expect(c.percent).toBe(0);
    expect(a.percent / b.percent).toBeCloseTo(1.5);
    expect(a.percent + b.percent).toBeCloseTo(1);

    setOverrides([]);
    ctx.windowManager.processFloats();
    expect(c.isFloat()).toBe(false);
    expect(c.percent).toBeCloseTo(1 / 3);
    expect(a.percent / b.percent).toBeCloseTo(1.5);
  });

  it("Always on Top on C gives up its share and C takes one when unpinned", () => {
    const { a, b, c } = buildABC();

    c.nodeValue.above = true;
    ctx.windowManager.processFloats();
    expect(c.isFloat()).toBe(true);
    expect(c.percent).toBe(0);
    expect(a.percent / b.percent).toBeCloseTo(1.5);
    expect(a.percent + b.percent).toBeCloseTo(1);

    c.nodeValue.above = false;
    ctx.windowManager.processFloats();
    expect(c.isFloat()).toBe(false);
    expect(c.percent).toBeCloseTo(1 / 3);
    expect(a.percent / b.percent).toBeCloseTo(1.5);
  });

  it("windows that tile again in one render each take an equal share", () => {
    // X (0.6) and Y (0.4) beside two or three windows of class B, all floated by
    // a rule and tiled again together: each B takes 1/(2+N), X:Y stays 3:2
    for (const count of [2, 3]) {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const con = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
      con.layout = LAYOUT_TYPES.HSPLIT;
      const make = (wmClass, percent) => {
        const win = createMockWindow({ wm_class: wmClass, allows_resize: true });
        const node = ctx.tree.createNode(con.nodeValue, NODE_TYPES.WINDOW, win);
        node.mode = WINDOW_MODES.TILE;
        node.percent = percent;
        return node;
      };
      const x = make("X", 0.6 * (2 / (2 + count)));
      const y = make("Y", 0.4 * (2 / (2 + count)));
      const bs = Array.from({ length: count }, () => make("B", 1 / (2 + count)));
      const setOverrides = (overrides) => {
        ctx.configMgr.windowProps = { overrides };
        ctx.windowManager.windowProps = ctx.configMgr.windowProps;
      };

      setOverrides([{ wmClass: "B", mode: "float" }]);
      ctx.windowManager.processFloats();
      expect(x.percent).toBeCloseTo(0.6);
      expect(y.percent).toBeCloseTo(0.4);

      setOverrides([]);
      ctx.windowManager.processFloats();
      bs.forEach((b) => expect(b.percent).toBeCloseTo(1 / (2 + count)));
      expect(x.percent / y.percent).toBeCloseTo(1.5);
      expect(x.percent + y.percent).toBeCloseTo(2 / (2 + count));
      con.parentNode.removeChild(con);
    }
  });

  it("a window floated for a missing title gets its share back with the title", () => {
    const { a, b, c } = buildABC();
    const title = c.nodeValue.get_title();

    c.nodeValue.get_title = () => "";
    ctx.windowManager.processFloats();
    expect(c.isFloat()).toBe(true);
    expect(c.percent).toBe(0);
    expect(a.percent / b.percent).toBeCloseTo(1.5);
    expect(a.percent + b.percent).toBeCloseTo(1);

    c.nodeValue.get_title = () => title;
    ctx.windowManager.processFloats();
    expect(c.isFloat()).toBe(false);
    [0.48, 0.32, 0.2].forEach((share, i) => expect([a, b, c][i].percent).toBeCloseTo(share));
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("a window floated for a missing title and then by the user takes an equal share", () => {
    const { c } = buildABC();
    const title = c.nodeValue.get_title();
    ctx.display.get_focus_window.mockReturnValue(c.nodeValue);

    c.nodeValue.get_title = () => "";
    ctx.windowManager.processFloats();
    c.nodeValue.get_title = () => title;
    ctx.windowManager.command(FLOAT_ACTION);
    expect(c.isFloat()).toBe(true);
    ctx.windowManager.command(FLOAT_ACTION);
    expect(c.percent).toBeCloseTo(1 / 3);
  });

  it("a window that joins other windows while its title is missing takes an equal share", () => {
    const { a, b, c } = buildABC();
    const row = ctx.tree.split(a, "HORIZONTAL", true);
    ctx.tree.rehome([b], row, true);
    [a.percent, b.percent] = [0.7, 0.3];
    const title = c.nodeValue.get_title();
    c.nodeValue.get_title = () => "";
    ctx.windowManager.processFloats();
    expect(c.keptShare).toBeGreaterThan(0);

    ctx.tree.rehome([c], row, true);
    c.nodeValue.get_title = () => title;
    ctx.windowManager.processFloats();
    expect(c.percent).toBeCloseTo(1 / 3);
  });

  it("a workspace that stops tiling and tiles again keeps every share", () => {
    const { a, b, c } = buildABC();

    ctx.settings.set_string("workspace-skip-tile", "0");
    ctx.windowManager.processFloats();
    expect(c.isFloat()).toBe(true);
    ctx.settings.set_string("workspace-skip-tile", "");
    ctx.windowManager.processFloats();
    expect([a.percent, b.percent, c.percent]).toEqual([0.48, 0.32, 0.2]);
  });
});
