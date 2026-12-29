import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { CommandHandler } from "../../../lib/extension/command.js";
import { Timers } from "../../../lib/shared/timers.js";
import { NODE_TYPES, LAYOUT_TYPES, ORIENTATION_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import {
  createMockWindow,
  installGnomeGlobals,
  createMockSettings,
} from "../../mocks/helpers/index.js";
import { GrabOp } from "../../mocks/gnome/Meta.js";

/**
 * CommandHandler unit tests
 *
 * Tests for the CommandHandler class which processes keyboard and action commands.
 * Uses mocked WindowManager/Tree to verify CommandHandler calls the right methods.
 */
describe("CommandHandler", () => {
  let commandHandler;
  let mockWm;
  let mockTree;
  let mockNodeWindow;
  let mockMetaWindow;
  let mockSettings;
  let mockExt;
  let ctx;

  /**
   * Creates a mock node window with parent chain
   */
  function createMockNodeWindow(metaWindow) {
    const node = {
      nodeValue: metaWindow,
      nodeType: NODE_TYPES.WINDOW,
      mode: WINDOW_MODES.TILE,
      rect: { x: 0, y: 0, width: 800, height: 600 },
      parentNode: {
        layout: LAYOUT_TYPES.HSPLIT,
        childNodes: [],
        lastChild: null,
        lastTabFocus: null,
        isMonitor: vi.fn(() => false),
        appendChild: vi.fn(),
        parentNode: { layout: LAYOUT_TYPES.HSPLIT },
        isStackedOrTabbed() {
          return this.layout === LAYOUT_TYPES.STACKED || this.layout === LAYOUT_TYPES.TABBED;
        },
        setGroupLayout(layout) {
          this.layout = layout;
        },
        restoreSplitLayout(fallback) {
          this.layout = fallback;
        },
      },
      isFloat: vi.fn(() => false),
    };
    node.parentNode.lastChild = node;
    return node;
  }

  /**
   * Creates a mock WindowManager with all required methods
   */
  function createMockWindowManager(ext, tree, nodeWindow) {
    return {
      ext,
      tree,
      focusMetaWindow: nodeWindow?.nodeValue,
      findNodeWindow: vi.fn(() => nodeWindow),
      toggleFloatingMode: vi.fn(),
      move: vi.fn(),
      renderTree: vi.fn(),
      updateGroupFocus: vi.fn(),
      movePointerWith: vi.fn(),
      sameParentMonitor: vi.fn(() => true),
      determineSplitLayout: vi.fn(() => LAYOUT_TYPES.HSPLIT),
      applyDefaultLayoutToContainer: vi.fn(),
      floatAllWindows: vi.fn(),
      unfloatAllWindows: vi.fn(),
      floatWorkspace: vi.fn(),
      unfloatWorkspace: vi.fn(),
      prefsTitle: "Forge Preferences",
      reloadWindowOverrides: vi.fn(),
      toggleWorkspaceMonocle: vi.fn(),
      addFloatOverride: vi.fn(),
      resize: vi.fn(),
      expand: vi.fn(),
      shrink: vi.fn(),
      applyGoldenRatio: vi.fn(),
      moveCenter: vi.fn(),
      timers: new Timers(),
    };
  }

  /**
   * Creates a mock Tree with all required methods
   */
  function createMockTree(nodeWindow) {
    return {
      getTiledChildren: vi.fn(() => [nodeWindow]),
      resetShares: vi.fn(),
      flattenChains: vi.fn(),
      move: vi.fn(() => true),
      focus: vi.fn(() => nodeWindow),
      focusSibling: vi.fn(() => nodeWindow),
      swapSibling: vi.fn(() => nodeWindow),
      swap: vi.fn(),
      swapPairs: vi.fn(),
      split: vi.fn(),
      processGap: vi.fn((node) => node.rect),
      findNode: vi.fn(() => nodeWindow),
      attachNode: null,
    };
  }

  beforeEach(() => {
    ctx = installGnomeGlobals();

    mockMetaWindow = createMockWindow({ wm_class: "TestApp", title: "Test Window" });
    ctx.display.get_current_time.mockReturnValue(12345);
    ctx.display.get_tab_list = vi.fn(() => [mockMetaWindow]);

    mockSettings = createMockSettings({
      "focus-border-toggle": true,
      "tiling-mode-enabled": true,
      "stacked-tiling-mode-enabled": true,
      "tabbed-tiling-mode-enabled": true,
      "showtab-decoration-enabled": true,
      "window-gap-size-increment": 4,
    });

    mockExt = {
      settings: mockSettings,
      openPreferences: vi.fn(),
    };

    mockNodeWindow = createMockNodeWindow(mockMetaWindow);
    mockTree = createMockTree(mockNodeWindow);
    mockWm = createMockWindowManager(mockExt, mockTree, mockNodeWindow);
    commandHandler = new CommandHandler(mockWm);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  describe("WindowGoldenRatio command", () => {
    it("should delegate to wm.applyGoldenRatio", () => {
      commandHandler.execute({ name: "WindowGoldenRatio" });

      expect(mockWm.applyGoldenRatio).toHaveBeenCalledTimes(1);
    });
  });

  describe("WindowResetSizes command", () => {
    it("should reset sibling percentages for parent node", () => {
      commandHandler.execute({ name: "WindowResetSizes" });

      expect(mockTree.resetShares).toHaveBeenCalledWith(mockNodeWindow.parentNode);
    });

    it("should reset sibling percentages for grandparent node", () => {
      commandHandler.execute({ name: "WindowResetSizes" });

      expect(mockTree.resetShares).toHaveBeenCalledWith(mockNodeWindow.parentNode.parentNode);
    });

    it("should render tree after reset", () => {
      commandHandler.execute({ name: "WindowResetSizes" });

      expect(mockWm.renderTree).toHaveBeenCalledWith("window-reset-sizes");
    });

    it("should do nothing if no focus window node", () => {
      mockWm.findNodeWindow.mockReturnValue(null);

      commandHandler.execute({ name: "WindowResetSizes" });

      expect(mockTree.resetShares).not.toHaveBeenCalled();
    });

    it("should handle missing grandparent gracefully", () => {
      mockNodeWindow.parentNode.parentNode = null;

      commandHandler.execute({ name: "WindowResetSizes" });

      // Should still reset parent
      expect(mockTree.resetShares).toHaveBeenCalledWith(mockNodeWindow.parentNode);
    });
  });

  describe("LayoutStackedToggle command", () => {
    beforeEach(() => {
      mockSettings.get_boolean.mockImplementation((key) => {
        if (key === "stacked-tiling-mode-enabled") return true;
        return false;
      });
    });

    it("should toggle from HSPLIT to STACKED", () => {
      mockNodeWindow.parentNode.layout = LAYOUT_TYPES.HSPLIT;

      commandHandler.execute({ name: "LayoutStackedToggle" });

      expect(mockNodeWindow.parentNode.layout).toBe(LAYOUT_TYPES.STACKED);
    });

    it("should toggle from STACKED to split layout", () => {
      mockNodeWindow.parentNode.layout = LAYOUT_TYPES.STACKED;

      commandHandler.execute({ name: "LayoutStackedToggle" });

      expect(mockWm.determineSplitLayout).toHaveBeenCalled();
    });

    it("should split first if parent is monitor", () => {
      mockNodeWindow.parentNode.isMonitor.mockReturnValue(true);

      commandHandler.execute({ name: "LayoutStackedToggle" });

      expect(mockTree.split).toHaveBeenCalledWith(
        mockNodeWindow,
        ORIENTATION_TYPES.HORIZONTAL,
        true
      );
    });

    it("keeps the focused window shown when switching from tabbed (forge-0ym6)", () => {
      mockNodeWindow.parentNode.layout = LAYOUT_TYPES.TABBED;

      commandHandler.execute({ name: "LayoutStackedToggle" });

      expect(mockWm.updateGroupFocus).toHaveBeenCalledWith(mockNodeWindow);
    });

    it("should do nothing if stacked mode disabled", () => {
      mockSettings.get_boolean.mockReturnValue(false);

      commandHandler.execute({ name: "LayoutStackedToggle" });

      expect(mockNodeWindow.parentNode.layout).toBe(LAYOUT_TYPES.HSPLIT);
    });

    it("should do nothing if no focus window", () => {
      mockWm.findNodeWindow.mockReturnValue(null);

      expect(() => {
        commandHandler.execute({ name: "LayoutStackedToggle" });
      }).not.toThrow();
    });
  });

  describe("LayoutTabbedToggle command", () => {
    beforeEach(() => {
      mockSettings.get_boolean.mockImplementation((key) => {
        if (key === "tabbed-tiling-mode-enabled") return true;
        return false;
      });
    });

    it("should toggle from HSPLIT to TABBED", () => {
      mockNodeWindow.parentNode.layout = LAYOUT_TYPES.HSPLIT;

      commandHandler.execute({ name: "LayoutTabbedToggle" });

      expect(mockNodeWindow.parentNode.layout).toBe(LAYOUT_TYPES.TABBED);
    });

    it("records the focused window as the new group's shown window", () => {
      mockNodeWindow.parentNode.layout = LAYOUT_TYPES.HSPLIT;

      commandHandler.execute({ name: "LayoutTabbedToggle" });

      expect(mockWm.updateGroupFocus).toHaveBeenCalledWith(mockNodeWindow);
    });

    it("should toggle from TABBED to split layout and clear lastTabFocus", () => {
      mockNodeWindow.parentNode.layout = LAYOUT_TYPES.TABBED;
      mockNodeWindow.parentNode.lastTabFocus = mockMetaWindow;

      commandHandler.execute({ name: "LayoutTabbedToggle" });

      expect(mockWm.determineSplitLayout).toHaveBeenCalled();
      expect(mockNodeWindow.parentNode.lastTabFocus).toBeNull();
    });

    it("should do nothing if tabbed mode disabled", () => {
      mockSettings.get_boolean.mockReturnValue(false);

      commandHandler.execute({ name: "LayoutTabbedToggle" });

      expect(mockNodeWindow.parentNode.layout).toBe(LAYOUT_TYPES.HSPLIT);
    });
  });

  describe("ConfigReload command", () => {
    it("should call reloadWindowOverrides", () => {
      commandHandler.execute({ name: "ConfigReload" });

      expect(mockWm.reloadWindowOverrides).toHaveBeenCalled();
    });

    it("says in one notification what it can't use in the files (forge-43j7)", () => {
      const configSync = { importAll: () => ({}), problems: [] };
      const configMgr = { windowRulesProblem: null };
      Object.assign(mockWm.ext, { configSync, configMgr });
      const notify = vi.mocked(Main.notify).mockClear();

      commandHandler.execute({ name: "ConfigReload" });
      expect(notify).not.toHaveBeenCalled();

      configSync.problems = [
        { file: "settings.json", ignored: ["behavior.typo", "appearence"] },
        { file: "keybindings.json", ignored: [] },
      ];
      configMgr.windowRulesProblem = { file: "rules.json", ignored: [] };
      commandHandler.execute({ name: "ConfigReload" });
      expect(notify).toHaveBeenCalledOnce();
      const lines = notify.mock.calls[0][1].split("\n");
      expect(lines).toEqual([
        "settings.json: ignored: behavior.typo, appearence",
        expect.stringMatching(/^keybindings.json: could not be read/),
        expect.stringMatching(/^rules.json: could not be read/),
      ]);

      // Asked again, it says so again
      commandHandler.execute({ name: "ConfigReload" });
      expect(notify).toHaveBeenCalledTimes(2);
    });
  });

  describe("MovePointerToFocus command", () => {
    it("should call movePointerWith with force option", () => {
      commandHandler.execute({ name: "MovePointerToFocus" });

      expect(mockWm.movePointerWith).toHaveBeenCalledWith(mockNodeWindow, { force: true });
    });

    it("should not call movePointerWith if no focus window", () => {
      mockWm.findNodeWindow.mockReturnValue(null);

      commandHandler.execute({ name: "MovePointerToFocus" });

      expect(mockWm.movePointerWith).not.toHaveBeenCalled();
    });
  });

  describe("WorkspaceMonocleToggle command", () => {
    it("should call toggleWorkspaceMonocle", () => {
      commandHandler.execute({ name: "WorkspaceMonocleToggle" });

      expect(mockWm.toggleWorkspaceMonocle).toHaveBeenCalled();
    });
  });

  describe("WindowSwapLastActive command", () => {
    const onActiveWorkspace = (overrides = {}) =>
      createMockWindow({
        ...overrides,
        workspace: ctx.display.get_workspace_manager().get_active_workspace(),
      });

    it("should swap with last active window", () => {
      const lastActiveWindow = onActiveWorkspace({ title: "Last Active" });
      const lastActiveNode = { nodeValue: lastActiveWindow };

      // Most recently used first: the focused window, then the last active one.
      ctx.display.get_tab_list.mockReturnValue([mockMetaWindow, lastActiveWindow]);
      mockTree.findNode.mockReturnValue(lastActiveNode);

      commandHandler.execute({ name: "WindowSwapLastActive" });

      expect(mockTree.findNode).toHaveBeenCalledWith(lastActiveWindow);
      expect(mockTree.swapPairs).toHaveBeenCalledWith(lastActiveNode, mockNodeWindow);
    });

    // Mutter's tab list leads with other workspaces' windows that demand attention.
    it("should skip a window on another workspace", () => {
      const elsewhere = createMockWindow({ title: "Urgent", workspace: {} });
      const lastActiveWindow = onActiveWorkspace({ title: "Last Active" });
      ctx.display.get_tab_list.mockReturnValue([elsewhere, mockMetaWindow, lastActiveWindow]);

      commandHandler.execute({ name: "WindowSwapLastActive" });

      expect(mockTree.findNode).toHaveBeenCalledWith(lastActiveWindow);
      expect(mockTree.findNode).not.toHaveBeenCalledWith(elsewhere);
    });

    it("should not swap with a window on another monitor", () => {
      ctx.display.get_tab_list.mockReturnValue([mockMetaWindow, onActiveWorkspace()]);
      mockWm.sameParentMonitor.mockReturnValue(false);

      commandHandler.execute({ name: "WindowSwapLastActive" });

      expect(mockTree.swapPairs).not.toHaveBeenCalled();
    });

    it("should not swap when the focused window is the only one", () => {
      commandHandler.execute({ name: "WindowSwapLastActive" });

      expect(mockTree.swapPairs).not.toHaveBeenCalled();
    });

    it("should move pointer after swap", () => {
      ctx.display.get_tab_list.mockReturnValue([mockMetaWindow, onActiveWorkspace()]);
      commandHandler.execute({ name: "WindowSwapLastActive" });

      expect(mockWm.movePointerWith).toHaveBeenCalledWith(mockNodeWindow);
    });

    it("should render tree after swap", () => {
      ctx.display.get_tab_list.mockReturnValue([mockMetaWindow, onActiveWorkspace()]);
      commandHandler.execute({ name: "WindowSwapLastActive" });

      expect(mockWm.renderTree).toHaveBeenCalledWith("swap-last-active");
    });

    it("should not swap if no focus window", () => {
      mockWm.findNodeWindow.mockReturnValue(null);

      commandHandler.execute({ name: "WindowSwapLastActive" });

      expect(mockTree.swapPairs).not.toHaveBeenCalled();
    });
  });

  describe("ShowTabDecorationToggle command", () => {
    beforeEach(() => {
      mockSettings.get_boolean.mockImplementation((key) => {
        if (key === "tabbed-tiling-mode-enabled") return true;
        if (key === "showtab-decoration-enabled") return true;
        return false;
      });
    });

    it("should toggle showtab-decoration-enabled setting", () => {
      commandHandler.execute({ name: "ShowTabDecorationToggle" });

      expect(mockSettings.set_boolean).toHaveBeenCalledWith("showtab-decoration-enabled", false);
    });

    it("should do nothing if tabbed mode disabled", () => {
      mockSettings.get_boolean.mockReturnValue(false);

      commandHandler.execute({ name: "ShowTabDecorationToggle" });

      expect(mockSettings.set_boolean).not.toHaveBeenCalled();
    });

    it("should do nothing if no focus window", () => {
      mockWm.findNodeWindow.mockReturnValue(null);

      commandHandler.execute({ name: "ShowTabDecorationToggle" });

      expect(mockSettings.set_boolean).not.toHaveBeenCalled();
    });
  });

  describe("Window resize commands", () => {
    it("should resize right with amount", () => {
      commandHandler.execute({ name: "WindowResizeRight", amount: 50 });

      expect(mockWm.resize).toHaveBeenCalledWith(GrabOp.KEYBOARD_RESIZING_E, 50);
    });

    it("should resize left with amount", () => {
      commandHandler.execute({ name: "WindowResizeLeft", amount: 30 });

      expect(mockWm.resize).toHaveBeenCalledWith(GrabOp.KEYBOARD_RESIZING_W, 30);
    });

    it("should resize top with amount", () => {
      commandHandler.execute({ name: "WindowResizeTop", amount: 40 });

      expect(mockWm.resize).toHaveBeenCalledWith(GrabOp.KEYBOARD_RESIZING_N, 40);
    });

    it("should resize bottom with amount", () => {
      commandHandler.execute({ name: "WindowResizeBottom", amount: 60 });

      expect(mockWm.resize).toHaveBeenCalledWith(GrabOp.KEYBOARD_RESIZING_S, 60);
    });
  });

  describe("WindowExpand command", () => {
    it("should expand on both axes via wm.expand (forge-gm0z)", () => {
      commandHandler.execute({ name: "WindowExpand", amount: 20 });

      // forge-gm0z: a single two-axis expand replaces the four overlapping
      // grabs that clobbered this.grabOp.
      expect(mockWm.expand).toHaveBeenCalledWith(20);
      expect(mockWm.resize).not.toHaveBeenCalled();
    });
  });

  describe("WindowShrink command", () => {
    it("should shrink on both axes via wm.shrink (forge-gm0z)", () => {
      commandHandler.execute({ name: "WindowShrink", amount: 20 });

      expect(mockWm.shrink).toHaveBeenCalledWith(20);
      expect(mockWm.resize).not.toHaveBeenCalled();
    });
  });

  describe("SnapLayoutMove command", () => {
    beforeEach(() => {
      mockMetaWindow.get_work_area_current_monitor = vi.fn(() => ({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      }));
      mockMetaWindow.get_frame_rect = vi.fn(() => ({
        x: 100,
        y: 100,
        width: 800,
        height: 600,
      }));
    });

    it("should snap to left with layout amount", () => {
      commandHandler.execute({
        name: "SnapLayoutMove",
        direction: "left",
        amount: 0.5,
      });

      expect(mockNodeWindow.rect.width).toBe(960); // 0.5 * 1920
      expect(mockNodeWindow.rect.x).toBe(0);
    });

    it("should snap to right with layout amount", () => {
      commandHandler.execute({
        name: "SnapLayoutMove",
        direction: "right",
        amount: 0.5,
      });

      expect(mockNodeWindow.rect.width).toBe(960);
      expect(mockNodeWindow.rect.x).toBe(960); // 1920 - 960
    });

    it("should add float override if window not floating", () => {
      mockNodeWindow.isFloat.mockReturnValue(false);

      commandHandler.execute({
        name: "SnapLayoutMove",
        direction: "left",
        amount: 0.5,
      });

      // forge-qh2: snap floats the window instance (withWmId=true), not the whole
      // wm_class, so windowDestroy's per-window removal can clean it up.
      expect(mockWm.addFloatOverride).toHaveBeenCalledWith(mockMetaWindow, true);
    });

    it("should not add a float override if window is already floating", () => {
      mockNodeWindow.isFloat.mockReturnValue(true);

      commandHandler.execute({
        name: "SnapLayoutMove",
        direction: "right",
        amount: 0.5,
      });

      expect(mockWm.addFloatOverride).not.toHaveBeenCalled();
    });

    it("should call move with calculated rect", () => {
      commandHandler.execute({
        name: "SnapLayoutMove",
        direction: "left",
        amount: 0.5,
      });

      expect(mockWm.move).toHaveBeenCalled();
    });

    it("should queue render event", () => {
      commandHandler.execute({
        name: "SnapLayoutMove",
        direction: "left",
        amount: 0.5,
      });

      expect(mockWm.timers.has("snap-layout-move")).toBe(true);
    });

    it("should not snap if no focus window", () => {
      mockWm.findNodeWindow.mockReturnValue(null);

      commandHandler.execute({
        name: "SnapLayoutMove",
        direction: "left",
        amount: 0.5,
      });

      expect(mockWm.move).not.toHaveBeenCalled();
    });
  });

  describe("Unknown command", () => {
    it("should handle unknown command gracefully", () => {
      expect(() => {
        commandHandler.execute({ name: "UnknownCommand" });
      }).not.toThrow();
    });
  });

  // forge-zrl: cyclic focus/swap dispatch.
  describe("FocusNext/FocusPrev/SwapNext/SwapPrev commands", () => {
    it("FocusNext cycles focus forward and updates stacked/tabbed focus", () => {
      commandHandler.execute({ name: "FocusNext" });
      expect(mockTree.focusSibling).toHaveBeenCalledWith(mockNodeWindow, 1);
      expect(mockWm.updateGroupFocus).toHaveBeenCalled();
    });

    it("FocusPrev cycles focus backward", () => {
      commandHandler.execute({ name: "FocusPrev" });
      expect(mockTree.focusSibling).toHaveBeenCalledWith(mockNodeWindow, -1);
    });

    it("SwapNext swaps forward and re-renders when a swap happened", () => {
      commandHandler.execute({ name: "SwapNext" });
      expect(mockTree.swapSibling).toHaveBeenCalledWith(mockNodeWindow, 1);
      expect(mockWm.renderTree).toHaveBeenCalledWith("swap-sibling", true);
      expect(mockWm.movePointerWith).toHaveBeenCalledWith(mockNodeWindow);
    });

    it("SwapPrev swaps backward", () => {
      commandHandler.execute({ name: "SwapPrev" });
      expect(mockTree.swapSibling).toHaveBeenCalledWith(mockNodeWindow, -1);
    });

    it("SwapNext does not re-render when no swap target exists", () => {
      mockTree.swapSibling.mockReturnValue(null);
      commandHandler.execute({ name: "SwapNext" });
      expect(mockWm.renderTree).not.toHaveBeenCalled();
    });
  });
});
