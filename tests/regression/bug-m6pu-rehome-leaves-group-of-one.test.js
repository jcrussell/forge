import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES, ORIENTATION_TYPES } from "../../lib/extension/tree.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-m6pu: a window sent to another workspace leaves its container through
 * Tree.rehome. It cleaned up less than Tree.detach: a tabbed group left with one
 * tab stayed a group, with its title bar.
 */
describe("forge-m6pu: a window sent away leaves its container as a close does", () => {
  let ctx;
  let wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "auto-exit-tabbed": true },
      globals: { workspaceManager: { workspaceCount: 2 } },
    });
    wm = ctx.windowManager;
    vi.spyOn(wm, "renderTree").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  function track(id) {
    const [ws0] = ctx.workspaces;
    const metaWindow = createMockWindow({ id, title: id, workspace: ws0 });
    ws0._windows.push(metaWindow);
    wm.trackWindow(ctx.display, metaWindow);
    wm.updateMetaWorkspaceMonitor("track", 0, metaWindow);
    wm.processFloats();
    return wm.findNodeWindow(metaWindow);
  }

  // As GNOME sends them: every window has moved by the time the reconcile runs
  function send(...nodes) {
    const [ws0, ws1] = ctx.workspaces;
    for (const { nodeValue } of nodes) {
      ws0._windows.splice(ws0._windows.indexOf(nodeValue), 1);
      ws1._windows.push(nodeValue);
      nodeValue.change_workspace(ws1);
    }
    wm._reconcileWindowHomes();
    wm.processFloats();
  }

  // ws0: A | <layout>[B, C]
  function groupBeside(layout) {
    const [a, b, c] = ["A", "B", "C"].map(track);
    const group = ctx.tree.split(b, ORIENTATION_TYPES.VERTICAL, true);
    ctx.tree.detach(c);
    ctx.tree.attach(c, group);
    group.setGroupLayout(layout);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
    return { a, b, c, group };
  }

  it("a tabbed group left with one tab is a split again", () => {
    const { b, c, group } = groupBeside(LAYOUT_TYPES.TABBED);

    send(c);

    expect(group.childNodes).toEqual([b]);
    expect(group.layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("a stacked group left with one window stays stacked", () => {
    const { c, group } = groupBeside(LAYOUT_TYPES.STACKED);

    send(c);

    expect(group.layout).toBe(LAYOUT_TYPES.STACKED);
  });

  it("a tabbed group sent whole stays tabbed", () => {
    const { b, c, group } = groupBeside(LAYOUT_TYPES.TABBED);

    send(b, c);

    expect(group.layout).toBe(LAYOUT_TYPES.TABBED);
    expect(group.childNodes).toEqual([b, c]);
    expect(group.parentNode).toBe(ctx.tree.monitorNode(ctx.workspaces[1], 0));
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("the split it leaves is re-oriented by its shape (auto-reorient-on-close)", () => {
    ctx.settings.set_boolean("auto-reorient-on-close", true);
    const { b, c, group } = groupBeside(LAYOUT_TYPES.HSPLIT);
    const d = track("D");
    ctx.tree.detach(d);
    ctx.tree.attach(d, group);
    group.layout = LAYOUT_TYPES.HSPLIT;
    group.rect = { x: 0, y: 0, width: 400, height: 1000 };

    send(c);

    expect(group.childNodes).toContain(b);
    expect(group.layout).toBe(LAYOUT_TYPES.VSPLIT);
  });

  it("a direction chosen with Split goes along when its lone window is sent", () => {
    const a = track("A");
    a.parentNode.splitChosenFor = a.nodeValue;

    send(a);

    expect(a.parentNode).toBe(ctx.tree.monitorNode(ctx.workspaces[1], 0));
    expect(a.parentNode.splitChosenFor).toBe(a.nodeValue);
    expect(ctx.tree.monitorNode(ctx.workspaces[0], 0).splitChosenFor).toBeNull();
  });

  it("the windows that stay take the share of the one that left", () => {
    const [a, b, c] = ["A", "B", "C"].map(track);
    ctx.tree.setShares(
      a.parentNode,
      new Map([
        [a, 0.5],
        [b, 0.3],
        [c, 0.2],
      ])
    );

    send(a);

    expect(b.percent).toBeCloseTo(0.6);
    expect(c.percent).toBeCloseTo(0.4);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
