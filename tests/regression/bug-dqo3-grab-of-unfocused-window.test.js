import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split } from "../mocks/helpers/resizeSim.js";
import { setPointer } from "../mocks/helpers/index.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * forge-dqo3: the grab holds the window Mutter grabbed, but its motion was sent
 * only while that window was the focused one, and a resize read the focused
 * window's frame. The drop targets left out the focused window, not the grabbed
 * one. A drag or resize of a window without focus showed no preview, dropped
 * nowhere and snapped back.
 */
describe("forge-dqo3: a grab of a window without focus", () => {
  let sim;
  const widths = () => sim.slots("width", "a", "b", "c");

  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  it.each([
    ["another window has focus", "c"],
    ["no window has focus", null],
  ])("resizes with its neighbour while %s", (_name, focused) => {
    sim = createResizeSim(split("HSPLIT", "a", "b", "c"));
    sim.grab("a", GrabOp.RESIZING_E, focused);
    sim.drag({ dw: 90 }, 3);
    expect(widths()).toEqual([490, 310, 400]);
    sim.release();
    expect(widths()).toEqual([490, 310, 400]);
  });

  it.each([
    ["another window has focus", "c"],
    ["no window has focus", null],
  ])("previews its drop while %s", (_name, focused) => {
    sim = createResizeSim(split("HSPLIT", "a", "b", "c"));
    sim.ctx.extension.keybindings = { allowDragDropTile: () => true };
    sim.grab("a", GrabOp.MOVING, focused);
    setPointer(600, 450);
    sim.meta("a").move_frame(true, 300, 10);
    sim.wm.updateMetaPositionSize(sim.meta("a"), "position-changed");
    expect(sim.wm.grab.target).toBe(sim.nodes.b);
    expect(sim.wm.grab.preview).not.toBe(null);
  });

  it("can drop on the focused window, and never on itself", () => {
    sim = createResizeSim(split("HSPLIT", "a", "b", "c"));
    sim.grab("a", GrabOp.MOVING, "c");
    const { a, c } = sim.nodes;
    expect(sim.wm.sortedWindows).toContain(c.nodeValue);
    expect(sim.wm.sortedWindows).not.toContain(a.nodeValue);
    // Focus moving in the drag lists the targets again
    sim.wm.trackCurrentMonWs();
    expect(sim.wm.sortedWindows).toContain(c.nodeValue);
    expect(sim.wm.sortedWindows).not.toContain(a.nodeValue);
  });

  it("another window's change is not the grab's motion", () => {
    sim = createResizeSim(split("HSPLIT", "a", "b", "c"));
    sim.grab("a", GrabOp.RESIZING_E);
    const motion = vi.spyOn(sim.wm.grab, "motion");
    sim.wm.updateMetaPositionSize(sim.meta("b"), "size-changed");
    expect(motion).not.toHaveBeenCalled();
    sim.wm.updateMetaPositionSize(sim.meta("a"), "size-changed");
    expect(motion).toHaveBeenCalledTimes(1);
  });

  it("a drag looks again for its target when the tiles move under a still pointer", () => {
    sim = createResizeSim(split("HSPLIT", "a", "b", "c", "d"));
    sim.ctx.extension.keybindings = { allowDragDropTile: () => true };
    sim.grab("d", GrabOp.MOVING);
    setPointer(450, 450);
    sim.wm.updateMetaPositionSize(sim.meta("d"), "position-changed");
    expect(sim.wm.grab.target).toBe(sim.nodes.b);

    // b closes: a and c take its place, and a is under the pointer
    sim.tree.removeNode(sim.nodes.b);
    sim.wm.trackCurrentMonWs();
    sim.render();
    sim.wm.updateMetaPositionSize(sim.meta("a"), "size-changed");
    expect(sim.wm.grab.target).toBe(sim.nodes.a);
  });
});
