import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-8luq: the window tab's click handler resolves its siblings through
 * this.parentNode, which is null on a detached node. It must tolerate that the
 * way the CON tab handler does and still activate the window.
 */
describe("Bug forge-8luq: window tab click on a detached node", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  it("does not throw when the tab is clicked after the node lost its parent", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const { nodeWindow } = createWindowNode(ctx.tree, monitor);
    const titleButton = nodeWindow.tab.get_children()[1];
    expect(titleButton).toBeTruthy();

    nodeWindow.parentNode = null;

    expect(() => titleButton.emit("clicked", titleButton)).not.toThrow();
    expect(nodeWindow.tab.has_style_class_name("window-tabbed-tab-active")).toBe(true);
  });
});
