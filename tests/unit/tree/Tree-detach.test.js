import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES, POSITION } from "../../../lib/extension/tree.js";
import { MotionDirection } from "../../mocks/gnome/Meta.js";
import {
  createTreeFixture,
  createWindowNode,
  createContainerNode,
  getWorkspaceAndMonitor,
} from "../../mocks/helpers/index.js";
import { takeLoggedErrors } from "../../mocks/helpers/logError.js";

/**
 * Tree.detach is the one way a node leaves its container (forge-l1qb.6), and
 * Tree.attach the way a detached node goes back in.
 */
describe("Tree.detach and Tree.attach", () => {
  let ctx;
  let monitor;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true });
    monitor = getWorkspaceAndMonitor(ctx).monitor;
    monitor.layout = LAYOUT_TYPES.HSPLIT;
  });

  afterEach(() => {
    ctx.cleanup();
  });

  const win = (parent) => createWindowNode(ctx.tree, parent).nodeWindow;

  it("refuses to move a monitor, with a logged error (forge-dync)", () => {
    win(monitor);
    const workspace = monitor.parentNode;

    expect(ctx.tree.detach(monitor)).toBeNull();

    expect(monitor.parentNode).toBe(workspace);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
    const [{ message }] = takeLoggedErrors();
    expect(message).toBe("Forge: detach");
  });

  it("removes each container the node leaves empty and returns them", () => {
    const a = win(monitor);
    const outer = createContainerNode(monitor, LAYOUT_TYPES.VSPLIT);
    const inner = createContainerNode(outer, LAYOUT_TYPES.HSPLIT);
    const b = win(inner);

    expect(ctx.tree.detach(b)).toEqual([inner, outer]);

    expect(b.parentNode).toBeNull();
    expect(monitor.childNodes).toEqual([a]);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("flattens the container it leaves holding only a container", () => {
    const outer = createContainerNode(monitor, LAYOUT_TYPES.HSPLIT);
    const a = win(outer);
    const inner = createContainerNode(outer, LAYOUT_TYPES.VSPLIT);
    const [b, c] = [win(inner), win(inner)];

    expect(ctx.tree.detach(a)).toEqual([inner]);

    expect(outer.layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(outer.childNodes).toEqual([b, c]);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("keeps a stacked group over a split", () => {
    const group = createContainerNode(monitor, LAYOUT_TYPES.STACKED);
    const a = win(group);
    const split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
    win(split);
    win(split);

    expect(ctx.tree.detach(a)).toEqual([]);

    expect(group.layout).toBe(LAYOUT_TYPES.STACKED);
    expect(group.childNodes).toEqual([split]);
  });

  it("points attachNode away from a container it removed", () => {
    win(monitor);
    const con = createContainerNode(monitor, LAYOUT_TYPES.VSPLIT);
    const b = win(con);
    ctx.tree.attachNode = con;

    ctx.tree.detach(b);

    expect(ctx.tree.attachNode).toBeNull();
  });

  it("attaches before or after an anchor, or first or last without one", () => {
    const [a, b] = [win(monitor), win(monitor)];
    const nodes = [1, 2, 3, 4].map(() => win(monitor));
    nodes.forEach((n) => ctx.tree.detach(n));

    ctx.tree.attach(nodes[0], monitor, a, POSITION.BEFORE);
    ctx.tree.attach(nodes[1], monitor, a, POSITION.AFTER);
    ctx.tree.attach(nodes[2], monitor, null, POSITION.BEFORE);
    ctx.tree.attach(nodes[3], monitor, null, POSITION.AFTER);

    expect(monitor.childNodes).toEqual([nodes[2], nodes[0], a, nodes[1], b, nodes[3]]);
    expect(ctx.tree.getNodeByType(NODE_TYPES.WINDOW)).toHaveLength(6);
    // attach does not settle the shares yet (forge-l1qb.7)
    expect(ctx.tree.verifyIntegrity().filter((v) => v.rule !== "share-sum")).toEqual([]);
  });

  it("moves into a container the detach flattens: the node lands where its children went", () => {
    const outer = createContainerNode(monitor, LAYOUT_TYPES.HSPLIT);
    const w = win(outer);
    const inner = createContainerNode(outer, LAYOUT_TYPES.VSPLIT);
    const [a, b] = [win(inner), win(inner)];

    expect(ctx.tree.move(w, MotionDirection.RIGHT)).toBe(true);

    expect(outer.layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(outer.childNodes).toEqual([w, a, b]);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
