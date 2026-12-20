// Forge E2E test bridge (forge-1gu).
//
// Installed ONCE per ShellProxy connection into gnome-shell's persistent Eval global as
// `globalThis._forgeTestBridge`, then invoked by thin Python call sites in shell_proxy.py
// (e.g. `globalThis._forgeTestBridge.getTreeStructure()`). Centralizes the three things that
// were copy-pasted across ~15 tree-query Shell.Eval snippets: Forge root resolution, the
// {x,y,width,height} rect projection, and the recursive tree walk (as a few small combinators,
// NOT one universal walker).
//
// Runs in gnome-shell's `Eval` scope (GJS). Phase-0 verified (see
// e2e-bridge-cross-eval-main-resolution): a function defined here and called from a later,
// separate Eval STILL resolves the bare `Main` Eval-global. Use bare `Main` — NOT
// imports.ui.main, which throws "import declarations may only appear at top level of a module"
// on GNOME 49 (ESM) because the legacy imports.ui.* loader can't load the ES-module ui/main.js.
//
// Each method returns the SAME value/sentinel its old inline body returned, so the Python call
// sites stay byte-identical: object methods `return JSON.stringify(...)`, others return a bare
// string ('ERROR'/'-1'/'false'/'NO_NODE'/...) or String(n).
//
// eslint-env: this is GJS, not Node/browser. `Main`, `global`, `imports` and the GI namespaces
// are gnome-shell Eval globals declared in eslint.config.js (forge-mpt). `Main` stays in the
// inline directive below because it is the one bare-name Eval global that isn't a GI namespace;
// `globalThis` is a JS built-in (no directive needed).
/* global Main */

(function () {
  if (globalThis._forgeTestBridge) return "ok"; // idempotency belt-and-suspenders (Python flag is primary guard)

  const FORGE_UUID = "forge@jcrussell.github.io";

  // The recurring focus-on-hover poll: the one timer that is not work Forge still has to do.
  const POINTER_FOCUS_POLL = "pointer-focus";

  // --- Forge's internals ------------------------------------------------------------------------
  // The one place the suite reads them, so the same tests run against releases that keep them
  // elsewhere: up to v2026.12, GLib source ids and the grab on the WindowManager, actors on tree
  // nodes and window actors, and flags on Meta.Window. Tests reach it as
  // globalThis._forgeTestBridge.internals. A test asserts what a user can see; what it has to
  // ask of Forge itself goes through here.
  const OLD_TIMER_IDS = {
    _renderTreeSrcId: "render",
    _reloadTreeSrcId: "reload",
    _wsWindowAddSrcId: "window-added",
    _windowHomeReconcileSrcId: "window-home-reconcile",
    _queueSourceId: "event-queue",
    _manualResizeEndId: "manual-resize-end",
    _workspaceChangingTimeoutId: "workspace-changing",
    _pointerFocusTimeoutId: POINTER_FOCUS_POLL,
  };
  const internals = {
    /** The names of the timeouts and idles the WindowManager has scheduled. */
    timerKeys(wm) {
      if (wm.timers) return wm.timers.keys().map((key) => (typeof key === "string" ? key : "pin"));
      const pins = global
        .get_window_actors()
        .filter((actor) => actor.meta_window?._forgeStackTimeoutId)
        .map(() => "pin");
      const ids = Object.keys(OLD_TIMER_IDS).filter((id) => wm[id]);
      return [...ids.map((id) => OLD_TIMER_IDS[id]), ...pins];
    },

    /** What Forge has noted on a window: {awaitingFirstFrame, requestedRect}. */
    record(metaWindow) {
      return (
        metaWindow._forge ?? {
          awaitingFirstFrame: metaWindow.forgeAwaitingFirstFrame,
          requestedRect: metaWindow._forgeRequestedRect,
        }
      );
    },

    /** The grab in progress: {node, window, target, preview, state, holds(node), motion()}. */
    grab(wm) {
      if (wm.grab) return wm.grab;
      const held = () =>
        reduceTree(
          wm.tree,
          (acc, n) => ({ acc: acc ?? (n.previewHint || n.grabMode ? n : null) }),
          null
        );
      return {
        get node() {
          return wm._draggedNodeWindow ?? held();
        },
        get window() {
          return this.node?.nodeValue ?? null;
        },
        get target() {
          return wm.nodeWinAtPointer ?? null;
        },
        set target(node) {
          wm.nodeWinAtPointer = node;
        },
        get preview() {
          return held()?.previewHint ?? null;
        },
        get state() {
          return this.node?.grabMode ?? null;
        },
        holds(node) {
          return !!node && (node === wm._draggedNodeWindow || !!node.grabMode);
        },
        motion() {
          wm._handleMoving(this.node);
        },
      };
    },

    /** The index of the workspace a WORKSPACE node stands for. */
    workspaceIndex(node) {
      const { nodeValue } = node;
      return typeof nodeValue === "string" ? Number(nodeValue.slice(2)) : nodeValue.index();
    },

    /** The title bar strip of a stacked or tabbed container, or null. */
    stripOf(tree, con) {
      return (tree.titleBars ? tree.titleBars.stripOf(con) : con.decoration) ?? null;
    },

    /** The tab of a child of such a container, or null. */
    tabOf(tree, node) {
      return (tree.titleBars ? tree.titleBars.tabOf(node) : node.tab) ?? null;
    },

    /** The focus and split borders of a window actor: {focus, split}. */
    bordersOf(wm, actor) {
      if (wm.decorationManager.bordersOf) return wm.decorationManager.bordersOf(actor);
      return { focus: actor.border ?? null, split: actor.splitBorder ?? null };
    },
  };

  // Resolve GI namespaces ONCE at install time and capture them in the method closures.
  // imports.gi.* works in the Eval scope; capturing here avoids re-importing per call and
  // sidesteps any question of imports.* reachability from a later eval (Phase 0 only verified
  // bare `Main`). Meta: count_maximized_windows (MaximizeFlags fallback). Clutter/St:
  // the virtual-input + overlay helpers folded in from shell_proxy.py (forge-9q3).
  const Meta = imports.gi.Meta;
  const Clutter = imports.gi.Clutter;
  const St = imports.gi.St;
  const GLib = imports.gi.GLib;

  // --- Forge root resolution (absorbs _forge_root_js) -----------------------------------------
  // `class Tree extends Node` and its ctor calls super(NODE_TYPES.ROOT, ...) (lib/extension/
  // tree.js), so the Tree instance IS the root node — there is no `.root` property (forge-g14).
  // Re-resolves EVERY call: a Forge disable/enable does NOT clear globalThis, so this stays
  // correct without any cache invalidation. Returns null when Forge or its tree is unavailable;
  // callers map that null to their own sentinel.
  function root() {
    const forge = Main.extensionManager.lookup(FORGE_UUID);
    if (!forge || !forge.stateObj) return null;
    const ext = forge.stateObj;
    if (!ext.extWm || !ext.extWm.tree) return null;
    return ext.extWm.tree;
  }

  // Forge's stateObj (the extension's runtime state), or null if Forge isn't loaded. Used by
  // the non-tree methods that read configMgr / settings / extWm.windowProps rather than the tree.
  function forgeExt() {
    const forge = Main.extensionManager.lookup(FORGE_UUID);
    return forge && forge.stateObj ? forge.stateObj : null;
  }

  // --- Rect projection (absorbs the ~8 {x,y,width,height} copies) ------------------------------
  function rect(r) {
    return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
  }

  function sameRect(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  }

  // Is `w` out of sight behind fullscreen ones of `windows`? What is off the screen does not count.
  function behindFullscreen(w, windows) {
    const frame = w.get_frame_rect();
    const stack = global.display.sort_windows_by_stacking(windows);
    const above = stack
      .slice(stack.indexOf(w) + 1)
      .filter((o) => o.is_fullscreen() && !o.minimized);
    const monitors = Array.from({ length: global.display.get_n_monitors() }, (_, i) =>
      global.display.get_monitor_geometry(i)
    ).filter((monitor) => monitor.overlap(frame));
    return (
      monitors.length > 0 &&
      monitors.every((monitor) => above.some((o) => o.get_frame_rect().contains_rect(monitor)))
    );
  }

  // --- Forge's outstanding work (pendingWork, layoutState) -------------------------------------
  //   timers         = names of the timers still scheduled (idle renders, reloads, 200ms
  //                    window-add/window-create waits, the 220ms focus and Move
  //                    finishes, the 300ms workspace-change guard, ...)
  //   awaitingFrames = windows Forge tracks but whose first frame hasn't arrived yet
  //   busy           = any of the above
  const NO_PENDING_WORK = { busy: false, timers: [], awaitingFrames: 0 };

  function pendingState(wm) {
    const timers = internals.timerKeys(wm).filter((key) => key !== POINTER_FOCUS_POLL);
    const metaWindows = global
      .get_window_actors()
      .map((a) => a.meta_window)
      .filter(Boolean);
    const awaitingFrames = metaWindows.filter((w) => internals.record(w).awaitingFirstFrame).length;
    return {
      busy: timers.length > 0 || awaitingFrames > 0,
      timers,
      awaitingFrames,
    };
  }

  // --- Traversal combinators (small + explicit, NOT one universal walker) ----------------------

  // Pre-order first-match. Returns the first node for which pred(node) is truthy, else null.
  // Absorbs findNodeByClass / findNodeByWindow. No depth guard (matches the originals).
  function firstMatch(node, pred) {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.childNodes || []) {
      const found = firstMatch(child, pred);
      if (found) return found;
    }
    return null;
  }

  // Pre-order reduce. fn(acc, node) -> { acc, descend? }; recursion into a node's children is
  // skipped when fn returns descend === false. The explicit `descend` flag is what lets this one
  // combinator express both countWindows (STOP at WINDOW nodes) and countDescendants / the tiled
  // walk (visit everything) without a hidden policy.
  function reduceTree(node, fn, seed) {
    if (!node) return seed;
    const r = fn(seed, node);
    let acc = r.acc;
    if (r.descend !== false) {
      for (const child of node.childNodes || []) {
        acc = reduceTree(child, fn, acc);
      }
    }
    return acc;
  }

  // A title bar strip of Forge's (title-bars.js): the only actor it parents into window_group
  // with exactly this style class (a background tab's border has another beside it).
  function isStrip(actor) {
    return actor instanceof St.BoxLayout && actor.get_style_class_name() === "window-tabbed-bg";
  }

  /**
   * Up to v2026.12 a grab acts on the focused window, and focus() lands on a later main-loop
   * turn: there, answer `metaWindow` as the focus until the returned function is called.
   */
  function holdFocusFor(wm, metaWindow) {
    if (wm.grab) return () => {};
    const { display } = global;
    const original = display.get_focus_window;
    display.get_focus_window = () => metaWindow;
    return () => (display.get_focus_window = original);
  }

  function bordersOwnedBy(actor) {
    const wm = forgeExt()?.extWm;
    return wm ? internals.bordersOf(wm, actor) : null;
  }

  // Each strip a node of the tree owns, with that node.
  function stripOwners(tree) {
    return reduceTree(
      tree,
      (acc, n) => {
        const strip = internals.stripOf(tree, n);
        return { acc: strip ? acc.set(strip, n) : acc };
      },
      new Map()
    );
  }

  // Nested-object build. project(node, mappedChildren) -> object. Children are mapped first
  // (depth-first). maxDepth null = unbounded (get_forge_tree); a number caps depth, returning
  // null past it (get_tree_structure uses 10) — the null lands in the parent's children array,
  // matching the original serializeNode behavior. Absorbs the two divergent serializeNodes.
  function mapTree(node, project, maxDepth, depth) {
    depth = depth || 0;
    if (!node) return null;
    if (maxDepth != null && depth > maxDepth) return null;
    const children = (node.childNodes || []).map((c) => mapTree(c, project, maxDepth, depth + 1));
    return project(node, children);
  }

  // Predicate helper: a WINDOW node whose Meta.Window has the given wm_class. Only windows
  // expose get_wm_class(), so non-window nodes never match.
  function isWindowOfClass(node, wmClass) {
    const v = node.nodeValue;
    return !!(v && v.get_wm_class && v.get_wm_class() === wmClass);
  }

  globalThis._forgeTestBridge = {
    internals,
    // expose primitives for reuse / debugging
    root,
    rect,
    firstMatch,
    reduceTree,
    mapTree,

    // === POC methods (Phase 2) — one per combinator. Byte-identical to their old inline bodies. ===

    // firstMatch — was get_forge_node_for_window (shell_proxy.py:362)
    getForgeNodeForWindow(wmClass) {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const node = firstMatch(r, (n) => isWindowOfClass(n, wmClass));
        if (!node) return JSON.stringify(null);
        return JSON.stringify({
          nodeType: node.nodeType,
          layout: node.layout,
          parentLayout: node.parentNode?.layout,
          rect: node.rect, // raw (the original did NOT project here)
        });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // forge-kvao/forge-s6g: shadow get_min_size (a client size) on the LEFTMOST window of a
    // class so the min-size redistribution can be exercised deterministically in
    // e2e (no headless app reports a large min-width). The own-property override
    // lives on the live Meta.Window and so survives the async render cycle. A
    // re-render is triggered so computeSizes re-runs with the injected minimum.
    setLeftmostWindowMinSize(wmClass, minWidth, minHeight) {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const wins = reduceTree(
          r,
          (acc, n) => {
            if (isWindowOfClass(n, wmClass)) acc.push(n);
            return { acc };
          },
          []
        );
        if (wins.length === 0) return JSON.stringify({ error: "no windows of class" });
        const target = wins.reduce((a, b) =>
          b.nodeValue.get_frame_rect().x < a.nodeValue.get_frame_rect().x ? b : a
        );
        const win = target.nodeValue;
        if (!win._origGetMinSize) win._origGetMinSize = win.get_min_size;
        win.get_min_size = () => [true, minWidth, minHeight];
        const ext = forgeExt();
        if (ext && ext.extWm) ext.extWm.renderTree("e2e-minsize");
        // get_min_size() is a client size; Forge lays out frames. Report the
        // window's real frame-minus-client extents (negative for CSD shadows)
        // so the caller can tell which frame size the minimum amounts to.
        const frame = win.get_frame_rect();
        const client = win.frame_rect_to_client_rect(frame);
        return JSON.stringify({
          ok: true,
          id: win.get_id(),
          rect: rect(frame),
          frameExtents: {
            width: frame.width - client.width,
            height: frame.height - client.height,
          },
        });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // forge-kvao: undo setLeftmostWindowMinSize for every shadowed window of the
    // class and re-render, so the change does not leak into later tests.
    resetWindowMinSize(wmClass) {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const count = reduceTree(
          r,
          (acc, n) => {
            const v = n.nodeValue;
            if (isWindowOfClass(n, wmClass) && v._origGetMinSize) {
              v.get_min_size = v._origGetMinSize;
              delete v._origGetMinSize;
              return { acc: acc + 1 };
            }
            return { acc };
          },
          0
        );
        const ext = forgeExt();
        if (ext && ext.extWm) ext.extWm.renderTree("e2e-minsize-reset");
        return JSON.stringify({ ok: true, reset: count });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // mapTree — was get_tree_structure (shell_proxy.py:1109), depth guard 10
    getTreeStructure() {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const project = (node, children) => ({
          nodeType: node.nodeType,
          layout: node.layout,
          childCount: node.childNodes ? node.childNodes.length : 0,
          wmClass: node.nodeValue?.get_wm_class?.() || null,
          title: node.nodeValue?.title || null,
          children: children,
        });
        return JSON.stringify(mapTree(r, project, 10));
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // reduceTree — was count_tiled_windows_of_class (shell_proxy.py:520). Visits all nodes;
    // counts WINDOW nodes of the class whose mode !== 'FLOAT'.
    countTiledWindowsOfClass(wmClass) {
      try {
        const r = root();
        if (!r) return "-1";
        const tiled = reduceTree(
          r,
          (acc, n) => {
            const hit =
              n.nodeType === "WINDOW" && isWindowOfClass(n, wmClass) && n.mode !== "FLOAT";
            return { acc: hit ? acc + 1 : acc };
          },
          0
        );
        return String(tiled);
      } catch (e) {
        return "-1";
      }
    },

    // === Remaining tree methods (Phase 3). Each byte-identical to its old inline body. ===

    // mapTree, NO depth guard — was get_forge_tree (shell_proxy.py:235)
    getForgeTree() {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const project = (node, children) => ({
          nodeType: node.nodeType,
          layout: node.layout,
          rect: rect(node.rect),
          children: children,
          windowTitle: node.nodeValue?.title || null,
          wmClass: node.nodeValue?.get_wm_class ? node.nodeValue.get_wm_class() : null,
        });
        return JSON.stringify(mapTree(r, project, null));
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // firstMatch by focused window, with the original focus-activation side effect — was
    // get_container_layout (shell_proxy.py:394)
    getContainerLayout() {
      try {
        const r = root();
        if (!r) return "ERROR";
        let focusWindow = global.display.get_focus_window();
        if (!focusWindow) {
          const ws = global.workspace_manager.get_active_workspace();
          const wins = ws.list_windows();
          if (wins.length > 0) {
            wins[0].activate(global.get_current_time());
            focusWindow = wins[0];
          }
        }
        if (!focusWindow) return "NO_FOCUS";
        const windowNode = firstMatch(r, (n) => n.nodeValue === focusWindow);
        if (!windowNode || !windowNode.parentNode) return "NO_NODE";
        return windowNode.parentNode.layout || "UNKNOWN";
      } catch (e) {
        return "ERROR";
      }
    },

    // firstMatch by class, mode check — was is_window_floating (shell_proxy.py:430)
    isWindowFloating(wmClass) {
      try {
        const r = root();
        if (!r) return "false";
        const node = firstMatch(r, (n) => isWindowOfClass(n, wmClass));
        if (!node) return "false";
        return node.mode === "FLOAT" ? "true" : "false";
      } catch (e) {
        return "false";
      }
    },

    // firstMatch by focused-window identity — was is_focused_window_floating (shell_proxy.py:467)
    isFocusedWindowFloating() {
      try {
        const r = root();
        if (!r) return "false";
        const fw = global.display.get_focus_window();
        if (!fw) return "false";
        const node = firstMatch(r, (n) => n.nodeValue === fw);
        if (!node) return "false";
        return node.mode === "FLOAT" ? "true" : "false";
      } catch (e) {
        return "false";
      }
    },

    // reduceTree, STOP at WINDOW nodes (descend:false) — was get_window_count (shell_proxy.py:902)
    getWindowCount() {
      try {
        const r = root();
        // forge-t3bb: an unresolvable Forge root means the extension is dead or
        // disabled — that must not look identical to "0 windows".
        if (!r) return "ERR_NO_ROOT";
        const count = reduceTree(
          r,
          (acc, n) => (n.nodeType === "WINDOW" ? { acc: acc + 1, descend: false } : { acc }),
          0
        );
        return String(count);
      } catch (e) {
        return "ERR_" + e;
      }
    },

    // firstMatch by class + projection — was get_node_for_window (shell_proxy.py:1007)
    getNodeForWindow(wmClass) {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const windowNode = firstMatch(r, (n) => isWindowOfClass(n, wmClass));
        if (!windowNode) return JSON.stringify({ error: "Window not found in tree" });
        const parent = windowNode.parentNode;
        return JSON.stringify({
          nodeType: windowNode.nodeType,
          layout: windowNode.layout,
          parentNodeType: parent?.nodeType || null,
          parentLayout: parent?.layout || null,
          siblingCount: parent ? parent.childNodes.length : 0,
          rect: rect(windowNode.rect),
        });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // firstMatch by class — was get_parent_layout (shell_proxy.py:1049)
    getParentLayout(wmClass) {
      try {
        const r = root();
        if (!r) return "ERROR";
        const windowNode = firstMatch(r, (n) => isWindowOfClass(n, wmClass));
        if (!windowNode || !windowNode.parentNode) return "NO_NODE";
        return windowNode.parentNode.layout || "UNKNOWN";
      } catch (e) {
        return "ERROR";
      }
    },

    // firstMatch by class — was get_sibling_count (shell_proxy.py:1077)
    getSiblingCount(wmClass) {
      try {
        const r = root();
        if (!r) return "ERR_NO_ROOT";
        const windowNode = firstMatch(r, (n) => isWindowOfClass(n, wmClass));
        if (!windowNode || !windowNode.parentNode) return "0";
        return String(windowNode.parentNode.childNodes.length);
      } catch (e) {
        return "0";
      }
    },

    // bespoke path-threading search (NOT firstMatch) — was get_focused_node_path
    // (shell_proxy.py:1142). Returns the path array from root to the focused window.
    getFocusedNodePath() {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const focusWindow = global.display.get_focus_window();
        if (!focusWindow) return JSON.stringify({ error: "No focused window" });
        function findNodePath(node, metaWindow, path) {
          if (!node) return null;
          const currentPath = [...path, { nodeType: node.nodeType, layout: node.layout }];
          if (node.nodeValue === metaWindow) return currentPath;
          for (const child of node.childNodes || []) {
            const found = findNodePath(child, metaWindow, currentPath);
            if (found) return found;
          }
          return null;
        }
        const nodePath = findNodePath(r, focusWindow, []);
        return JSON.stringify(nodePath || []);
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // firstMatch for a >=2-child container of `layout`, then activate its LAST window child.
    // WF4 (forge-fjs) asserts focus MOVES between genuine stacked/tabbed siblings, but which
    // window Mutter leaves focused after launch_window() varies by GNOME version (the d801a7d
    // family) — so the test must establish the precondition rather than assume it. Activating
    // the last child (which always has a previous sibling) lets a subsequent focus toward the
    // previous sibling (focus_up in STACKED, focus_left in TABBED) move deterministically on
    // every version. activate() is a direct Mutter call, not synthetic input, so it is reliable
    // where the keybinding path is not (forge-er8). Returns the activated window's id, else {error}.
    activateLastSiblingOf(layout) {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        // WORKSPACE nodes carry an HSPLIT layout too and hold one MONITOR child per
        // output, so on a two-monitor session they matched first and the "last child"
        // was a MONITOR, not a window. Only window containers qualify.
        const container = firstMatch(
          r,
          (n) =>
            (n.nodeType === "CON" || n.nodeType === "MONITOR") &&
            n.layout === layout &&
            (n.childNodes || []).length >= 2
        );
        if (!container) {
          return JSON.stringify({ error: "No >=2-child " + layout + " container" });
        }
        const children = container.childNodes;
        const metaWindow = children[children.length - 1].nodeValue;
        if (!metaWindow || !metaWindow.activate) {
          return JSON.stringify({ error: "Last child of " + layout + " is not a window" });
        }
        metaWindow.activate(global.get_current_time());
        return JSON.stringify({ id: metaWindow.get_id() });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // firstMatch by class + sibling projection — was get_window_siblings (shell_proxy.py:1177)
    getWindowSiblings(wmClass) {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const windowNode = firstMatch(r, (n) => isWindowOfClass(n, wmClass));
        if (!windowNode || !windowNode.parentNode) return JSON.stringify([]);
        const siblings = windowNode.parentNode.childNodes.map((sibling) => ({
          nodeType: sibling.nodeType,
          wmClass: sibling.nodeValue?.get_wm_class?.() || null,
          rect: rect(sibling.rect),
          childCount: sibling.childNodes ? sibling.childNodes.length : 0,
        }));
        return JSON.stringify(siblings);
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // bespoke explicit-stack walk (parent-ref + depth>20 guard) — was verify_tree_integrity
    // (shell_proxy.py:1217). Root's _parent is null and the walk seeds parent:null, so the
    // root's parentNode check is null===null (no spurious depth-0 error).
    verifyTreeIntegrity() {
      try {
        const r = root();
        if (!r) return JSON.stringify({ valid: false, errors: ["Tree not available"] });
        const errors = [];
        const stack = [{ node: r, parent: null, depth: 0 }];
        while (stack.length > 0) {
          const item = stack.pop();
          if (!item.node) continue;
          if (item.depth > 20) {
            errors.push("Tree depth exceeds 20 - possible cycle");
            continue;
          }
          if (item.node.parentNode !== item.parent) {
            errors.push("Node has incorrect parent reference at depth " + item.depth);
          }
          const children = item.node.childNodes || [];
          for (let i = 0; i < children.length; i++) {
            stack.push({ node: children[i], parent: item.node, depth: item.depth + 1 });
          }
        }
        return JSON.stringify({ valid: errors.length === 0, errors: errors });
      } catch (e) {
        return JSON.stringify({ valid: false, errors: [String(e)] });
      }
    },

    // === Fuzzer support (forge-cnrc) ===========================================================
    // The live fuzzer (tests/e2e/fuzz/) drives random action sequences and, after each one,
    // needs (a) a POSITIVE settle and (b) a deep, SOUND invariant oracle.
    //
    // (a) fuzzRenderNow() forces tree.render() SYNCHRONOUSLY. command()/renderTree() only QUEUE
    //     a GLib.idle_add render (window.js:1432-1457) and return before it fires, so a naive
    //     read sees window rects from before the last action. render() is synchronous and
    //     repairs no structure: the oracle reads the tree as the operations left it.
    //
    // (b) fuzzCheckInvariants() walks once and returns {valid, violations:[{rule,detail,path}]}.
    //     ONLY rules that are TRUE invariants of a correct tree are checked — three plausible
    //     rules were deliberately REJECTED after reading the code, do NOT re-add them:
    //       * "child percents sum to 1.0" everywhere — FALSE. The share rule (Tree._sharesValid)
    //         holds only in a split where windows tile: a stacked/tabbed group's children and
    //         every window where nothing tiles keep their shares for later, and the children
    //         may all have none (an even split). Where it holds it is checked, as share-sum,
    //         through Tree.verifyIntegrity below.
    //       * "no CON with 0 TILED children" — FALSE. A CON goes once it has no
    //         children at all (Tree.detach), NOT once getTiledChildren() is empty. A CON whose
    //         windows are all floated/minimized legitimately has 0 tiled children and survives.
    //       * "no single-WINDOW-child CON" — FALSE. The flatten (Tree._collapse) only
    //         flattens a CON whose lone child is itself a CON. Closing HSPLIT[CON[W1,W2],W3]->W2 leaves a
    //         valid CON[W1]. Only the single-CON-child case is the invariant.
    fuzzRenderNow() {
      try {
        const ext = forgeExt();
        if (!ext || !ext.extWm || !ext.extWm.tree) return "no-tree";
        ext.extWm.tree.render("e2e-fuzz");
        return "ok";
      } catch (e) {
        return "render-threw: " + e.message;
      }
    },

    // Revert STACKED/TABBED layout that LayoutStackedToggle / WorkspaceMonocleToggle leave on a
    // MONITOR or WORKSPACE node when the workspace is flat (no CON to absorb the toggle —
    // command.js:327). That layout persists in the tree and BLEEDS into the next seed in a
    // CONTINUE=1 run, breaking deterministic replay. Reset each such node back to its natural
    // per-monitor split default (determineSplitLayoutForRect, used at monitor.js:66; null-safe,
    // so it also handles a WORKSPACE node with no rect). CON nodes legitimately carry STACKED/
    // TABBED and ROOT keeps its ROOT layout, so both are left alone.
    fuzzResetNodeLayouts() {
      try {
        const ext = forgeExt();
        const wm = ext && ext.extWm;
        if (!wm || !wm.tree) return "no-tree";
        let reset = 0;
        reduceTree(
          wm.tree,
          (acc, n) => {
            const t = n.nodeType;
            if (
              (t === "MONITOR" || t === "WORKSPACE") &&
              (n.layout === "STACKED" || n.layout === "TABBED")
            ) {
              n.layout = wm.determineSplitLayoutForRect(n.rect);
              reset += 1;
            }
            return { acc };
          },
          null
        );
        return String(reset);
      } catch (e) {
        return "reset-threw: " + e.message;
      }
    },

    // opts: { gap?: number, tol?: number, render?: boolean }. gap = the configured window gap
    // (px); tol = extra slack on overlap (px). When render !== false, force a synchronous render
    // first so the oracle reads the settled tree (see fuzzRenderNow above).
    fuzzCheckInvariants(opts) {
      const o = opts || {};
      const gap = typeof o.gap === "number" ? o.gap : 0;
      const tol = typeof o.tol === "number" ? o.tol : 2;
      const violations = [];
      const add = (rule, detail, path) => violations.push({ rule, detail, path });
      try {
        if (o.render !== false) {
          const ext = forgeExt();
          if (ext && ext.extWm && ext.extWm.tree) {
            try {
              ext.extWm.tree.render("e2e-fuzz-check");
            } catch (e) {
              add("render-threw", e.message, "root");
              return JSON.stringify({ valid: false, violations });
            }
          }
        }
        const r = root();
        if (!r)
          return JSON.stringify({
            valid: false,
            violations: [{ rule: "tree-unavailable", detail: "Tree not available", path: "root" }],
          });

        // String enums (createEnum maps each name to itself, enum.js): nodeType/layout/mode are
        // the bare strings below — see NODE_TYPES/LAYOUT_TYPES (tree.js:37,45) and WINDOW_MODES
        // (window.js:60).
        const NODE_TYPES_OK = { ROOT: 1, MONITOR: 1, CON: 1, WINDOW: 1, WORKSPACE: 1 };
        const LAYOUTS_OK = { STACKED: 1, TABBED: 1, ROOT: 1, HSPLIT: 1, VSPLIT: 1, PRESET: 1 };
        const SPLITS = { HSPLIT: 1, VSPLIT: 1 };

        // m4: a real cycle check (visited-identity Set) replaces the old depth>20 heuristic —
        // base depth is already 3 and nested HSPLIT/VSPLIT never flatten, so depth alone was a
        // false-positive on legitimately deep trees. m5: seenWinIds detects two WINDOW nodes
        // wrapping the same Meta.Window.
        const visited = new Set();
        const seenWinIds = new Set();
        // Depth/size metrics (forge-cnrc): the fuzzer was found to explore wide-but-FLAT trees;
        // these expose the ACHIEVED shape so a run can show whether it actually builds depth.
        let maxDepth = 0;
        let nodes = 0;
        let cons = 0;
        let maxSplitFanout = 0; // max children under any HSPLIT/VSPLIT
        const stack = [{ node: r, parent: null, depth: 0, path: "root" }];
        while (stack.length > 0) {
          const item = stack.pop();
          const n = item.node;
          if (!n) continue;
          // m4: re-encountering a node IS the cycle — flag it and stop descending so the walk
          // terminates, rather than guessing from depth.
          if (visited.has(n)) {
            add("cycle", "node re-encountered during walk (cycle)", item.path);
            continue;
          }
          visited.add(n);
          nodes++;
          if (item.depth > maxDepth) maxDepth = item.depth;
          if (n.nodeType === "CON") cons++;
          if (n.layout === "HSPLIT" || n.layout === "VSPLIT") {
            const fan = (n.childNodes || []).length;
            if (fan > maxSplitFanout) maxSplitFanout = fan;
          }
          // m4: generous backstop against a pathologically deep (but acyclic) tree; no longer
          // described as a cycle, and high enough that real trees are always fully walked.
          if (item.depth > 256) {
            add("depth-exceeded", "tree depth > 256", item.path);
            continue;
          }
          if (n.parentNode !== item.parent)
            add("parent-ref", "parentNode does not match walk parent", item.path);
          if (!NODE_TYPES_OK[n.nodeType])
            add("node-type-domain", "unknown nodeType " + n.nodeType, item.path);
          if (n.layout != null && !LAYOUTS_OK[n.layout])
            add("layout-domain", "unknown layout " + n.layout, item.path);

          const children = n.childNodes || [];
          if (n.nodeType === "CON") {
            if (children.length === 0) add("empty-con", "CON with 0 children", item.path);
            // Mirrors the flatten (Tree._isConChain): a stacked/tabbed group whose only child
            // is a split is kept on purpose (forge-in5v), e.g. after closing W1 in
            // STACKED[W1, HSPLIT[W2, W3]].
            else if (
              children.length === 1 &&
              children[0].nodeType === "CON" &&
              !(n.isStackedOrTabbed() && !children[0].isStackedOrTabbed())
            )
              add(
                "con-single-con-child",
                "CON wrapping a single CON should be flattened",
                item.path
              );
          }
          if (n.nodeType === "WINDOW") {
            // m5: a WINDOW is a leaf by construction; any child means a corrupt insert.
            if (children.length > 0)
              add("window-not-leaf", "WINDOW node has " + children.length + " children", item.path);
            const w = n.nodeValue;
            let alive = false;
            let wid = null;
            try {
              if (w && typeof w.get_id === "function") wid = w.get_id();
              alive = !!(w && wid != null);
            } catch (e) {
              alive = false;
              wid = null;
            }
            if (!alive)
              add("dead-window-ref", "WINDOW node with dead/disposed Meta.Window", item.path);
            // m5: two distinct WINDOW nodes sharing one Meta.Window id is a duplicated mapping.
            else if (wid != null) {
              if (seenWinIds.has(wid))
                add("duplicate-window", "Meta.Window id " + wid + " mapped twice", item.path);
              else seenWinIds.add(wid);
            }
          }

          // Geometry: pairwise non-overlap of a split's direct tiled children. STACKED/TABBED are
          // skipped by construction (children fully overlap there by design — that is correct).
          if (SPLITS[n.layout]) {
            // B2: ask the shell's OWN getTiledChildren (tree.js:1290) which children are in the
            // layout. A CON whose windows are all floated is excluded there but keeps a STALE rect
            // (removeNode zeroes only percent, never rect), so iterating raw childNodes would
            // false-positive it against its expanded sibling. getTiledChildren already excludes
            // float/grab/minimized and correctly INCLUDES DEFAULT-mode tiled windows.
            let tiled;
            try {
              tiled = r.getTiledChildren(children);
            } catch (e) {
              tiled = [];
            }
            // From the tiled set additionally drop any node with a non-positive rect
            // (transient/collapsed) and any fullscreen OR maximized WINDOW (its rect is the whole
            // monitor by design — would overlap every sibling).
            const eligible = tiled.map((c) => {
              const rc = c.rect;
              if (!rc || rc.width <= 0 || rc.height <= 0) return null;
              if (c.nodeType === "WINDOW") {
                try {
                  const w = c.nodeValue;
                  if (w && w.is_fullscreen && w.is_fullscreen()) return null;
                  // get_maximized() was removed at Mutter 49 (get_maximize_flags()).
                  const maxFlags = w && (w.get_maximize_flags || w.get_maximized);
                  if (maxFlags && maxFlags.call(w)) return null;
                } catch (e) {
                  return null;
                }
              }
              return rc;
            });
            for (let i = 0; i < tiled.length; i++) {
              const a = eligible[i];
              if (!a) continue;
              for (let j = i + 1; j < tiled.length; j++) {
                const b = eligible[j];
                if (!b) continue;
                const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
                const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
                if (ox > gap + tol && oy > gap + tol) {
                  add(
                    "tiled-overlap",
                    "siblings overlap " + ox + "x" + oy + "px under " + n.layout,
                    item.path + "[" + i + "," + j + "]"
                  );
                }
              }
            }
          }

          // Geometry: a split's tiled children cover it. They sit end to end along the split
          // axis from the node's origin and each spans the other axis, so their slots leave
          // no hole and none reaches outside the container. With frame-off-slot
          // (fuzzFrameMismatch) this is "the tiles fill the work area".
          if (SPLITS[n.layout] && n.rect) {
            let tiled;
            try {
              tiled = r.getTiledChildren(children);
            } catch (e) {
              tiled = [];
            }
            const horizontal = n.layout === "HSPLIT";
            const [pos, size, crossPos, crossSize] = horizontal
              ? ["x", "width", "y", "height"]
              : ["y", "height", "x", "width"];
            let next = n.rect[pos];
            for (let i = 0; i < tiled.length; i++) {
              const rc = tiled[i].rect;
              if (
                !rc ||
                rc[pos] !== next ||
                rc[crossPos] !== n.rect[crossPos] ||
                rc[crossSize] !== n.rect[crossSize] ||
                (i === tiled.length - 1 && rc[pos] + rc[size] !== n.rect[pos] + n.rect[size])
              ) {
                const show = (q) => (q ? `${q.width}x${q.height}+${q.x}+${q.y}` : "none");
                add(
                  "split-not-filled",
                  `child ${i} of ${tiled.length} at ${show(rc)} in ${n.layout} ${show(n.rect)}`,
                  item.path
                );
                break;
              }
              next = rc[pos] + rc[size];
            }
          }

          for (let i = 0; i < children.length; i++) {
            stack.push({
              node: children[i],
              parent: n,
              depth: item.depth + 1,
              path: item.path + "/" + i + ":" + (children[i] ? children[i].nodeType : "null"),
            });
          }
        }
        // The tree's own invariants (Tree.verifyIntegrity, which dev builds run on every
        // render) that the walk above does not check itself: the share rule (share-sum), a
        // node reached twice, one WORKSPACE node per workspace in order (workspace-sync) and
        // one MONITOR node per monitor on each (monitor-children). con-chain is the walk's
        // con-single-con-child.
        const WALKED = {
          cycle: 1,
          "depth-exceeded": 1,
          "parent-ref": 1,
          "empty-con": 1,
          "con-chain": 1,
          "window-not-leaf": 1,
        };
        for (const v of r.verifyIntegrity()) {
          if (!WALKED[v.rule]) add(v.rule, v.node, "verifyIntegrity");
        }
        return JSON.stringify({
          valid: violations.length === 0,
          violations,
          stats: { maxDepth, nodes, cons, maxSplitFanout },
        });
      } catch (e) {
        return JSON.stringify({
          valid: false,
          violations: [{ rule: "oracle-threw", detail: String(e), path: "root" }],
        });
      }
    },

    // Quiescence probe: the work Forge still has to apply on a later main-loop turn
    // (pendingState). It only covers Forge's side: a move Forge has sent can still be in
    // flight in the compositor/client, which layoutState also checks.
    // Never throws — returns NO_PENDING_WORK on any error.
    pendingWork() {
      try {
        const wm = forgeExt()?.extWm;
        return JSON.stringify(wm ? pendingState(wm) : NO_PENDING_WORK);
      } catch (e) {
        return JSON.stringify(NO_PENDING_WORK);
      }
    },

    // Apply a Meta.Window STATE op to a positionally-selected window, for the fuzzer's
    // window-state class (forge-cnrc). These are raw Mutter ops (NOT Forge commands) that
    // exercise Forge's reaction paths: minimize/unminimize (leaves/rejoins the tile tree) and
    // fullscreen (triggers _reconcileFullscreenFloatDemotion). Both states are oracle-safe
    // (minimized + fullscreen windows are skipped in the overlap check). opts: {op, focus}.
    fuzzWindowState(opts) {
      try {
        const o = opts || {};
        const op = o.op;
        const hint = o.focus || null;
        const wins = global.workspace_manager.get_active_workspace().list_windows();
        if (!wins.length) return JSON.stringify({ ok: false, reason: "no-windows" });
        const pick = (cmp) => wins.reduce((b, x) => (cmp(x, b) ? x : b), wins[0]);
        let w = wins[0];
        if (hint === "leftmost") w = pick((x, b) => x.get_frame_rect().x < b.get_frame_rect().x);
        else if (hint === "rightmost")
          w = pick((x, b) => x.get_frame_rect().x > b.get_frame_rect().x);
        else if (hint === "topmost")
          w = pick((x, b) => x.get_frame_rect().y < b.get_frame_rect().y);
        else if (hint === "bottommost")
          w = pick((x, b) => x.get_frame_rect().y > b.get_frame_rect().y);
        if (op === "minimize") w.minimize();
        else if (op === "unminimize") w.unminimize();
        else if (op === "fullscreen") {
          if (!w.is_fullscreen()) w.make_fullscreen();
        } else if (op === "unfullscreen") {
          if (w.is_fullscreen()) w.unmake_fullscreen();
        } else if (op === "maximize" || op === "unmaximize") {
          // Mutter 49+ (un)maximize() take no flags and expose get_maximize_flags();
          // on 51 unmaximizing a non-maximized window is not a no-op, so guard it
          // the same way Compat.unmaximize does.
          const is49 = typeof w.get_maximize_flags === "function";
          const flags = is49 ? w.get_maximize_flags() : w.get_maximized();
          if (op === "maximize") is49 ? w.maximize() : w.maximize(Meta.MaximizeFlags.BOTH);
          else if (flags) is49 ? w.unmaximize() : w.unmaximize(Meta.MaximizeFlags.BOTH);
        } else if (op === "stick") w.stick();
        else if (op === "unstick") w.unstick();
        else return JSON.stringify({ ok: false, reason: "unknown-op:" + op });
        return JSON.stringify({ ok: true, op });
      } catch (e) {
        return JSON.stringify({ ok: false, error: e.message });
      }
    },

    // Simulate a drag-and-drop tile: drag the SRC window and drop it onto a ZONE of the TGT
    // window, exercising Forge's drop/reparent logic (moveWindowToPointer -> Arrange.dropRegions
    // /dropZone/_executeDropOperation) — the only path real keybindings can't reach
    // (forge-cnrc). opts: {src, tgt, zone}. Approach (robust + headless-deterministic): a real
    // pointer drag is flaky headless, so instead we (1) focus SRC, as the click
    // that starts a drag does, (2) _handleGrabOpBegin -> a tile drag (wm.grab), (3) MONKEYPATCH wm.getPointer to
    // return a point inside the chosen drop ZONE of TGT (all drop math routes through getPointer
    // via getDragPointer), (4) call moveWindowToPointer directly (bypasses the held-modifier
    // allowDragDropTile gate — we want the reparent logic, not the gate), (5) restore + end grab.
    fuzzDrag(opts) {
      const o = opts || {};
      const wm = forgeExt() && forgeExt().extWm;
      if (!wm) return JSON.stringify({ ok: false, reason: "no-wm" });
      const origGetPointer = wm.getPointer;
      let releaseFocus = () => {};
      try {
        const wins = global.workspace_manager.get_active_workspace().list_windows();
        if (wins.length < 2) return JSON.stringify({ ok: false, reason: "need-2-windows" });
        const pick = (hint) => {
          if (hint === "leftmost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().x < b.get_frame_rect().x ? x : b),
              wins[0]
            );
          if (hint === "rightmost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().x > b.get_frame_rect().x ? x : b),
              wins[0]
            );
          if (hint === "topmost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().y < b.get_frame_rect().y ? x : b),
              wins[0]
            );
          if (hint === "bottommost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().y > b.get_frame_rect().y ? x : b),
              wins[0]
            );
          return wins[0];
        };
        const src = pick(o.src);
        let tgt = pick(o.tgt);
        if (tgt === src) tgt = wins.find((x) => x !== src) || src;
        if (tgt === src) return JSON.stringify({ ok: false, reason: "src==tgt" });

        // Drop point inside TGT for the requested zone (regions are computed at 0.3 inset).
        const tr = tgt.get_frame_rect();
        const fx = { center: 0.5, left: 0.12, right: 0.88, top: 0.5, bottom: 0.5 };
        const fy = { center: 0.5, left: 0.5, right: 0.5, top: 0.12, bottom: 0.88 };
        const zone = o.zone in fx ? o.zone : "center";
        const px = Math.round(tr.x + tr.width * fx[zone]);
        const py = Math.round(tr.y + tr.height * fy[zone]);

        const display = global.display;
        const grabOp = Meta.GrabOp.MOVING_UNCONSTRAINED;
        // A real drag starts with a click that focuses SRC; without it the drop records SRC
        // as its group's shown window while Mutter's focus stays elsewhere (forge-mfev).
        try {
          src.focus(global.get_current_time());
        } catch (e) {}
        releaseFocus = holdFocusFor(wm, src);
        wm._handleGrabOpBegin(display, src, grabOp); // wm.grab holds SRC in a tile drag
        // Route the drop-ZONE math (Arrange.dropRegions/dropZone via getDragPointer) to the
        // chosen point inside TGT.
        wm.getPointer = function () {
          return [px, py, 0];
        };
        const dragged = internals.grab(wm).node || wm.findNodeWindow(src);
        // Drop target is deterministically TGT's node — we do NOT use _findNodeWindowAtPointer,
        // whose sortedWindows/isWindowAlive/getNodeByValue chain is built for a live pointer drag
        // and resolves null in this synthetic path. moveWindowToPointer just needs the grab's
        // target + a dragged tile + the (overridden) drag pointer for zone detection.
        internals.grab(wm).target = wm.findNodeWindow(tgt);
        // Capture BEFORE _handleGrabOpEnd, whose release forgets the target.
        const dropped = !!(dragged && internals.grab(wm).target);
        if (dropped) wm.moveWindowToPointer(dragged);
        const dbg = { zone, draggedMode: dragged ? dragged.mode : null, tgtNode: dropped };
        wm.getPointer = origGetPointer;
        wm._handleGrabOpEnd(display, src, grabOp);
        return JSON.stringify({ ok: true, zone, dropped, dbg });
      } catch (e) {
        wm.getPointer = origGetPointer;
        try {
          wm._handleGrabOpEnd(global.display, null, Meta.GrabOp.MOVING_UNCONSTRAINED);
        } catch (e2) {}
        return JSON.stringify({ ok: false, error: e.message });
      } finally {
        releaseFocus();
      }
    },

    // Like fuzzDrag, but drives the REAL grab LOOP across multiple waypoints instead of just
    // the two endpoints (forge-v9o7). fuzzDrag jumps straight to the drop math; this one walks
    // src-center -> via-centers -> a zone of TGT, invoking the grab's motion at each point so the
    // preview-hint St.Bin lifecycle, the debounce path, and the live-preview branch
    // (moveWindowToPointer(...,true)) all run across positions. opts: {src, tgt, zone, vias:[hint,...]}.
    //
    // Monkeypatches, all restored in finally (mirrors fuzzDrag's gate-bypass philosophy):
    //  - getPointer -> the current waypoint (patched AFTER begin so grab.startPointer keeps the
    //    real pointer and getDragPointer returns each waypoint).
    //  - findNodeWindowAtPointer -> deterministic hit-test of the current waypoint against live
    //    windows (the real sortedWindows chain resolves null in this synthetic path; see fuzzDrag).
    //  - allowDragDropTile -> true, so the live-preview branch AND the real drop in
    //    _handleGrabOpEnd actually fire headless (no modifier is held).
    fuzzDragPath(opts) {
      const o = opts || {};
      const wm = forgeExt() && forgeExt().extWm;
      if (!wm) return JSON.stringify({ ok: false, reason: "no-wm" });
      const origGetPointer = wm.getPointer;
      const origFindAtPointer = wm.findNodeWindowAtPointer;
      const origAllow = wm.allowDragDropTile;
      let ended = false;
      let releaseFocus = () => {};
      try {
        const wins = global.workspace_manager.get_active_workspace().list_windows();
        if (wins.length < 2) return JSON.stringify({ ok: false, reason: "need-2-windows" });
        const pick = (hint) => {
          if (hint === "leftmost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().x < b.get_frame_rect().x ? x : b),
              wins[0]
            );
          if (hint === "rightmost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().x > b.get_frame_rect().x ? x : b),
              wins[0]
            );
          if (hint === "topmost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().y < b.get_frame_rect().y ? x : b),
              wins[0]
            );
          if (hint === "bottommost")
            return wins.reduce(
              (b, x) => (x.get_frame_rect().y > b.get_frame_rect().y ? x : b),
              wins[0]
            );
          return wins[0];
        };
        const src = pick(o.src);
        let tgt = pick(o.tgt);
        if (tgt === src) tgt = wins.find((x) => x !== src) || src;
        if (tgt === src) return JSON.stringify({ ok: false, reason: "src==tgt" });

        // Build the waypoint trail: src center -> each via window's center -> the TGT drop zone.
        const center = (w) => {
          const r = w.get_frame_rect();
          return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
        };
        const tr = tgt.get_frame_rect();
        const fx = { center: 0.5, left: 0.12, right: 0.88, top: 0.5, bottom: 0.5 };
        const fy = { center: 0.5, left: 0.5, right: 0.5, top: 0.12, bottom: 0.88 };
        const zone = o.zone in fx ? o.zone : "center";
        const waypoints = [center(src)];
        for (const v of o.vias || []) {
          const vw = pick(v);
          if (vw !== src) waypoints.push(center(vw));
        }
        waypoints.push([
          Math.round(tr.x + tr.width * fx[zone]),
          Math.round(tr.y + tr.height * fy[zone]),
        ]);

        const display = global.display;
        const grabOp = Meta.GrabOp.MOVING_UNCONSTRAINED;
        // A real drag starts with a click that focuses SRC; without it the drop records SRC
        // as its group's shown window while Mutter's focus stays elsewhere (forge-mfev).
        try {
          src.focus(global.get_current_time());
        } catch (e) {}
        releaseFocus = holdFocusFor(wm, src);
        wm._handleGrabOpBegin(display, src, grabOp); // a tile drag of SRC; startPointer = real pointer
        const dragged = internals.grab(wm).node || wm.findNodeWindow(src);

        // Patch AFTER begin so grab.startPointer kept the real pointer.
        let cur = [0, 0, 0];
        wm.getPointer = function () {
          return cur;
        };
        // Resolve the hover target at the CURRENT waypoint, hit-testing live windows (excl. SRC).
        wm.findNodeWindowAtPointer = function () {
          const px = cur[0];
          const py = cur[1];
          for (const w of wins) {
            if (w === src) continue;
            const r = w.get_frame_rect();
            if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height)
              return wm.findNodeWindow(w);
          }
          return null;
        };
        wm.allowDragDropTile = function () {
          return true;
        };

        const trail = [];
        for (const wp of waypoints) {
          cur = [wp[0], wp[1], 0];
          // The drag's motion: creates/uses the preview + live-preview moveWindowToPointer
          if (internals.grab(wm).holds(dragged)) internals.grab(wm).motion("e2e-fuzz-dragpath");
          trail.push({
            x: wp[0],
            y: wp[1],
            atPointer: !!internals.grab(wm).target,
            hint: !!internals.grab(wm).preview,
          });
          try {
            wm.tree.render("e2e-fuzz-dragpath"); // synchronous render between moves (cf. fuzzRenderNow)
          } catch (e) {}
        }

        // Real drop happens HERE: _handleGrabOpEnd sees allowDragDropTile()===true and a moved
        // window, and calls moveWindowToPointer(focusNodeWindow) using the target the last move
        // resolved, then the grab's release destroys the preview. Mutter moves a dragged
        // window with the pointer and a drag Escape cancels ends where it began, so move SRC off
        // its begin frame first (centred on the drop point, or 1 px beside its start).
        const [ex, ey] = waypoints[waypoints.length - 1];
        const sr = src.get_frame_rect();
        let frameX = Math.round(ex - sr.width / 2);
        const frameY = Math.round(ey - sr.height / 2);
        if (frameX === sr.x && frameY === sr.y) frameX += 1;
        src.move_frame(true, frameX, frameY);
        wm._handleGrabOpEnd(display, src, grabOp);
        ended = true;
        return JSON.stringify({ ok: true, zone, waypoints: waypoints.length, trail });
      } catch (e) {
        return JSON.stringify({ ok: false, error: e.message });
      } finally {
        wm.getPointer = origGetPointer;
        wm.findNodeWindowAtPointer = origFindAtPointer;
        wm.allowDragDropTile = origAllow;
        if (!ended) {
          // Half-open grab (we threw before the normal end): defensively release it so no window
          // is stranded in a drag and no preview leaks. Mirror fuzzDrag's catch path.
          try {
            wm._handleGrabOpEnd(global.display, null, Meta.GrabOp.MOVING_UNCONSTRAINED);
          } catch (e2) {}
        }
        releaseFocus();
      }
    },

    // Write a Forge GSetting through the extension's own Gio.Settings, so its 'changed'
    // handler has run when this Eval returns (a write from the test process only reaches
    // gnome-shell on a later main-loop turn). `type` is a GVariant type string.
    setSetting(key, type, value, of = "settings") {
      const settings = forgeExt()?.[of]; // "settings", or "kbdSettings" for the shortcuts
      if (!settings) return "no-ext";
      settings.set_value(key, new GLib.Variant(type, value));
      return "ok";
    },

    // A Forge GSetting as the running extension sees it, as {value} (an object, so
    // ShellProxy.eval decodes scalars to their JSON type rather than a string).
    getSetting(key) {
      const ext = forgeExt();
      if (!ext || !ext.settings) return JSON.stringify({ value: null });
      return JSON.stringify({ value: ext.settings.get_value(key).deep_unpack() });
    },

    // Activate (switch to) a workspace by index, creating intermediate workspaces if needed, for
    // the fuzzer's workspace-switch chaos. Distinct from moveWindowToWorkspace (which moves the
    // focused window); this only changes the active workspace.
    activateWorkspace(wsIndex) {
      try {
        const wm = global.workspace_manager;
        const want = Math.max(0, wsIndex | 0);
        while (wm.get_n_workspaces() <= want)
          wm.append_new_workspace(false, global.get_current_time());
        const ws = wm.get_workspace_by_index(want);
        if (!ws) return JSON.stringify({ error: "workspace " + want + " unavailable" });
        ws.activate(global.get_current_time());
        return JSON.stringify({ ok: true, active: wm.get_active_workspace_index() });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },

    // firstMatch by class + reduceTree descendant count — was get_container_children_count
    // (shell_proxy.py:1451). countDescendants(parent) = nodes in parent's subtree, excluding
    // parent itself; reduceTree counts parent + descendants, so subtract 1.
    getContainerChildrenCount(wmClass) {
      try {
        const r = root();
        if (!r) return JSON.stringify({ error: "Tree not available" });
        const windowNode = firstMatch(r, (n) => isWindowOfClass(n, wmClass));
        if (!windowNode || !windowNode.parentNode)
          return JSON.stringify({ error: "Window or parent not found" });
        const parent = windowNode.parentNode;
        const totalDescendants = reduceTree(parent, (acc) => ({ acc: acc + 1 }), 0) - 1;
        return JSON.stringify({
          directChildren: parent.childNodes.length,
          totalDescendants: totalDescendants,
          parentLayout: parent.layout,
          parentNodeType: parent.nodeType,
        });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },
    // === Non-tree query + action methods (widen). Use global.*/forgeExt()/Meta, not the
    // tree. Each byte-identical to its old inline body, including the absence of a try/catch
    // where the original had none. ===

    // was is_forge_enabled (returns the raw extension's state, not stateObj)
    isForgeEnabled() {
      try {
        const ext = Main.extensionManager.lookup(FORGE_UUID);
        return ext && ext.state === 1;
      } catch (e) {
        return false;
      }
    },

    // was get_focused_window (auto-activates first window if none focused; no try/catch)
    getFocusedWindow() {
      let focusWindow = global.display.get_focus_window();
      if (!focusWindow) {
        const ws = global.workspace_manager.get_active_workspace();
        const windows = ws.list_windows();
        if (windows.length > 0) {
          windows[0].activate(global.get_current_time());
          focusWindow = windows[0];
        }
      }
      if (!focusWindow) return JSON.stringify({ error: "No focused window" });
      return JSON.stringify({
        id: focusWindow.get_id(),
        title: focusWindow.get_title(),
        wmClass: focusWindow.get_wm_class(),
        rect: rect(focusWindow.get_frame_rect()),
      });
    },

    // was get_windows (no try/catch)
    getWindows() {
      const workspace = global.workspace_manager.get_active_workspace();
      const windows = workspace.list_windows();
      return JSON.stringify(
        windows.map((w) => ({
          id: w.get_id(),
          title: w.get_title(),
          wmClass: w.get_wm_class(),
          pid: w.get_pid(),
          rect: rect(w.get_frame_rect()),
          isFocused: w.has_focus(),
        }))
      );
    },

    // The active workspace's frame rects, whether Forge has work pending (pendingState), and
    // whether the layout has landed: nothing pending and every window tiled with its frame at
    // renderRect, which is also the last rect move() requested (none if it never had to).
    // One read, so no work can queue between the checks. A float, or a tile Mutter holds
    // elsewhere (min size, maximized single window), has no such target, so `landed` is
    // false and the caller falls back to waiting for the frames to stop moving.
    layoutState() {
      const wm = forgeExt()?.extWm;
      const busy = !!wm && pendingState(wm).busy;
      const windows = global.workspace_manager.get_active_workspace().list_windows();
      const rects = windows.map((w) => rect(w.get_frame_rect()));
      const landed =
        !busy &&
        windows.every((w, i) => {
          const node = wm?.findNodeWindow(w);
          const target = node?.isTile() ? node.renderRect : null;
          const requested = internals.record(w).requestedRect;
          return (
            !!target && sameRect(rects[i], target) && (!requested || sameRect(requested, target))
          );
        });
      return JSON.stringify({ landed, busy, rects });
    },

    // was get_workspace_rect (no try/catch)
    getWorkspaceRect() {
      const workspace = global.workspace_manager.get_active_workspace();
      const monitor = global.display.get_primary_monitor();
      return JSON.stringify(rect(workspace.get_work_area_for_monitor(monitor)));
    },

    // was count_windows_of_class (workspace list_windows, NOT the tree)
    countWindowsOfClass(wmClass) {
      try {
        const ws = global.workspace_manager.get_active_workspace();
        const wins = ws.list_windows();
        let n = 0;
        for (const w of wins) {
          if (w.get_wm_class() === wmClass) n++;
        }
        return String(n);
      } catch (e) {
        return "-1";
      }
    },

    // was get_monitor_count
    getMonitorCount() {
      try {
        return String(global.display.get_n_monitors());
      } catch (e) {
        return "-1";
      }
    },

    // was move_focused_window_to_monitor
    moveFocusedWindowToMonitor(monitorIndex) {
      try {
        const w = global.display.get_focus_window();
        if (!w) return "NO_FOCUS";
        // Mutter's move_to_monitor ABORTS the process on an out-of-range index (libmutter
        // meta_monitor_manager_get_logical_monitor_from_number assertion, GNOME 49.6) — an
        // uncatchable C-level abort, NOT a JS-catchable clamp. Reject out-of-range here so a
        // fuzzer rehome (or a replayed repro carrying a stale index) hits this guard instead
        // of crashing the shell. Valid indices behave exactly as before.
        const n = global.display.get_n_monitors();
        if (monitorIndex < 0 || monitorIndex >= n) return "OUT_OF_RANGE";
        w.move_to_monitor(monitorIndex);
        return "ok";
      } catch (e) {
        return "ERR " + e;
      }
    },

    // was count_maximized_windows (Mutter ground truth; is_maximized() on 49+, else
    // get_maximized() === Meta.MaximizeFlags.BOTH)
    countMaximizedWindows() {
      try {
        const ws = global.workspace_manager.get_active_workspace();
        let n = 0;
        for (const w of ws.list_windows()) {
          const maxed =
            typeof w.is_maximized === "function"
              ? w.is_maximized()
              : w.get_maximized() === Meta.MaximizeFlags.BOTH;
          if (maxed) n++;
        }
        return String(n);
      } catch (e) {
        return "-1";
      }
    },

    // was get_config_dir
    getConfigDir() {
      try {
        const ext = forgeExt();
        if (!ext || !ext.configMgr) return "";
        return ext.configMgr.confDir;
      } catch (e) {
        return "";
      }
    },

    // forge-9sd (Bug #312): drive the theme manager's persistence path so a test can
    // verify a color change is written to overrides.css even when it is read-only.
    setThemeColor(selector, propertyName, value) {
      try {
        const ext = forgeExt();
        if (!ext || !ext.theme) return "no-theme";
        return ext.theme.setCssProperty(selector, propertyName, value) ? "ok" : "noop";
      } catch (e) {
        return "error:" + e;
      }
    },

    // The border St resolves for `styleClass` (space-separated classes): what a Forge
    // border actor with those classes would draw. JSON {color: "r,g,b,a" (top side),
    // widths: [top, right, bottom, left], radius: top-left}. A throwaway widget, so no
    // window is needed.
    getStyleBorder(styleClass) {
      const w = new St.Widget({ style_class: styleClass });
      try {
        Main.layoutManager.uiGroup.add_child(w);
        const node = w.get_theme_node();
        const c = node.get_border_color(St.Side.TOP);
        return JSON.stringify({
          color: [c.red, c.green, c.blue, c.alpha].join(","),
          widths: [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].map((side) =>
            node.get_border_width(side)
          ),
          radius: node.get_border_radius(St.Corner.TOPLEFT),
        });
      } catch (e) {
        return "error:" + e;
      } finally {
        w.destroy();
      }
    },

    // was get_wm_override_classes (extWm.windowProps cached overrides)
    getWmOverrideClasses() {
      try {
        const ext = forgeExt();
        if (!ext || !ext.extWm) return "[]";
        const wp = ext.extWm.windowProps;
        const ov = wp && wp.overrides ? wp.overrides : [];
        return JSON.stringify(ov.map((o) => o.wmClass));
      } catch (e) {
        return "[]";
      }
    },

    // was get_float_overrides (configMgr.windowProps, re-parsed each access)
    getFloatOverrides() {
      try {
        const ext = forgeExt();
        if (!ext || !ext.configMgr) return "[]";
        const props = ext.configMgr.windowProps;
        const overrides = props && props.overrides ? props.overrides : [];
        return JSON.stringify(overrides);
      } catch (e) {
        return "[]";
      }
    },

    // was remove_class_float_override (returns count removed)
    removeClassFloatOverride(wmClass) {
      try {
        const ext = forgeExt();
        if (!ext || !ext.configMgr) return "0";
        const cfg = ext.configMgr;
        const props = cfg.windowProps;
        const all = props && props.overrides ? props.overrides : [];
        const before = all.length;
        props.overrides = all.filter(
          (o) => !(o.wmClass === wmClass && !o.wmId && !o.wmTitle && o.mode === "float")
        );
        cfg.windowProps = props;
        const removed = before - props.overrides.length;
        // As ConfigReload after a hand edit (docs/user/rules.md): the window manager's
        // rules and the windows they decide follow the file. Without it the next float
        // toggle or close re-reads the file and drops the rule without deciding anyone.
        if (removed) ext.extWm?.reloadWindowOverrides(false);
        return String(removed);
      } catch (e) {
        return "0";
      }
    },

    // was close_all_windows (returns the count closed as a number; no try/catch)
    closeAllWindows() {
      const ws = global.workspace_manager.get_active_workspace();
      const windows = ws.list_windows();
      const count = windows.length;
      windows.forEach((w) => {
        // forge-191a: round-trip for a valid server timestamp. global.get_current_time()
        // returns CurrentTime (0) when there is no event being processed — and inside a
        // Shell.Eval there never is — so delete(0) made every meta_window_check_alive ping
        // fail with "bad serial", escalating to a freed-window SIGSEGV under event load.
        w.delete(global.display.get_current_time_roundtrip());
      });
      return count;
    },

    // was close_one_window (returns remaining count; no try/catch)
    closeOneWindow() {
      const ws = global.workspace_manager.get_active_workspace();
      const windows = ws.list_windows();
      if (windows.length === 0) return "0";
      // forge-191a: valid server timestamp (not CurrentTime/0); see closeAllWindows.
      windows[0].delete(global.display.get_current_time_roundtrip());
      return String(windows.length - 1);
    },

    // Total window count across ALL workspaces (forge-4b6: the fuzz session
    // spawns on whichever workspace its switch_ws step left active, so an
    // active-workspace-only sweep misses leftovers on other workspaces).
    getTotalWindowCount(but = []) {
      const wm = global.workspace_manager;
      let count = 0;
      for (let i = 0; i < wm.get_n_workspaces(); i++) {
        const windows = wm.get_workspace_by_index(i).list_windows();
        count += windows.filter((w) => !but.includes(w.get_title())).length;
      }
      return String(count);
    },

    // Undo what a test did to these windows as far as Mutter and Forge's rules know it, and
    // stack them in this order. Forge's tree is the caller's (ShellProxy.start_over).
    resetWindows(titles) {
      const { extWm } = forgeExt();
      const workspace = global.workspace_manager.get_workspace_by_index(0);
      const primary = global.display.get_primary_monitor();
      const all = global.display.list_all_windows();
      for (const title of titles) {
        const w = all.find((win) => win.get_title() === title);
        if (!w) return `no window ${title}`;
        extWm.removeWindowOverrides(w);
        if (w.is_fullscreen()) w.unmake_fullscreen();
        if (w.set_unmaximize_flags) w.unmaximize();
        else w.unmaximize(Meta.MaximizeFlags.BOTH);
        if (w.minimized) w.unminimize();
        if (w.is_above()) w.unmake_above();
        if (w.is_on_all_workspaces()) w.unstick();
        if (w.get_workspace() !== workspace) w.change_workspace(workspace);
        if (w.get_monitor() !== primary) w.move_to_monitor(primary);
        w.raise();
      }
      return "ok";
    },

    // Close the first window found on ANY workspace (forge-4b6). delete()
    // works without activating the window's workspace, so no focus games.
    // Returns the remaining total count.
    closeOneWindowAnyWorkspace(but = []) {
      const wm = global.workspace_manager;
      for (let i = 0; i < wm.get_n_workspaces(); i++) {
        const windows = wm
          .get_workspace_by_index(i)
          .list_windows()
          .filter((w) => !but.includes(w.get_title()));
        if (windows.length > 0) {
          // Close dialogs before their parents: a window with a modal child open
          // ignores delete().
          const target = windows.find((w) => w.get_transient_for()) || windows[0];
          // forge-191a: valid server timestamp (not CurrentTime/0); see closeAllWindows.
          target.delete(global.display.get_current_time_roundtrip());
          return this.getTotalWindowCount(but);
        }
      }
      return "0";
    },

    // Close the FOCUSED window via Mutter's delete() (reliable across versions,
    // unlike a synthetic alt+F4 which Clutter VirtualInputDevice fails to deliver
    // on older Mutter). Returns the closed window's id, or "no_focus".
    closeFocusedWindow() {
      const w = global.display.get_focus_window();
      if (!w) return "no_focus";
      const id = String(w.get_id());
      // forge-191a: valid server timestamp (not CurrentTime/0); see closeAllWindows.
      w.delete(global.display.get_current_time_roundtrip());
      return id;
    },

    // Move a window's frame from the compositor side, as an app or Mutter placement would.
    // No grab begins, so Forge does not mark the window as placed by the user. Returns the
    // frame rect read straight after the move, before Forge can react to it.
    moveWindowFrame(title, x, y) {
      const w = global.display.list_all_windows().find((win) => win.get_title() === title);
      if (!w) return "NO_WINDOW";
      w.move_frame(true, x, y);
      return JSON.stringify(rect(w.get_frame_rect()));
    },

    // Focus the window titled `title`: the way to target one tab of a stacked/tabbed
    // group, whose windows share a rect that positional focus hints cannot tell apart.
    activateWindow(title) {
      const w = global.display.list_all_windows().find((win) => win.get_title() === title);
      if (!w) return "NO_WINDOW";
      w.activate(global.display.get_current_time_roundtrip());
      return "ok";
    },

    // Tab bars on screen that belong to no live stacked/tabbed container: visible title
    // bar strips that no container of the tree owns, or whose container switched to a split
    // or holds no tiled window.
    strayTabBars() {
      const tree = root();
      if (!tree) return JSON.stringify([]);
      const owners = stripOwners(tree);
      const strayReason = (bar) => {
        const con = owners.get(bar);
        if (!con) return "no container";
        if (!con.isStackedOrTabbed()) return "not tabbed or stacked";
        if (!con.childNodes.some((n) => n.isWindow() && n.isTile())) return "no tabs";
        return "";
      };
      const stray = global.window_group
        .get_children()
        .filter((c) => isStrip(c) && c.visible && c.width > 0 && c.height > 0)
        .map((c) => ({ rect: rect(c), tabs: c.get_n_children(), reason: strayReason(c) }))
        .filter((bar) => bar.reason);
      return JSON.stringify(stray);
    },

    // Queue a full Forge render (renderTree), the path that also runs processFloats.
    // fuzzRenderNow calls tree.render() directly and skips processFloats.
    requestRender() {
      const wm = forgeExt()?.extWm;
      if (!wm) return "no-wm";
      wm.renderTree("e2e");
      return "ok";
    },

    // was ensure_focus (no try/catch)
    ensureFocus() {
      if (global.display.get_focus_window()) return "already_focused";
      const ws = global.workspace_manager.get_active_workspace();
      const windows = ws.list_windows();
      if (windows.length === 0) return "no_windows";
      windows[0].activate(global.get_current_time());
      return "activated";
    },

    // was invoke_forge_action — ext.extWm.command(action) with a temporary focus override
    // (and optional genuine focus). action is a plain object; focusHint is a string or null;
    // alsoActivate is a bool. See shell_proxy.invoke_forge_action for the forge-2n0 rationale.
    invokeForgeAction(action, focusHint, alsoActivate) {
      try {
        const ext = forgeExt();
        if (!ext) return "Error: Forge not loaded";
        if (!ext.extWm) return "Error: extWm not available";

        const ws = global.workspace_manager.get_active_workspace();
        const wins = ws.list_windows();
        const origFn = global.display.get_focus_window;
        let focusMethod = "natural";
        const hint = focusHint;

        if ((hint || !origFn.call(global.display)) && wins.length > 0) {
          let targetWin = wins[0];
          if (hint === "leftmost") {
            targetWin = wins.reduce(
              (best, w) => (w.get_frame_rect().x < best.get_frame_rect().x ? w : best),
              wins[0]
            );
          } else if (hint === "rightmost") {
            targetWin = wins.reduce(
              (best, w) => (w.get_frame_rect().x > best.get_frame_rect().x ? w : best),
              wins[0]
            );
          } else if (hint === "topmost") {
            targetWin = wins.reduce(
              (best, w) => (w.get_frame_rect().y < best.get_frame_rect().y ? w : best),
              wins[0]
            );
          } else if (hint === "bottommost") {
            targetWin = wins.reduce(
              (best, w) => (w.get_frame_rect().y > best.get_frame_rect().y ? w : best),
              wins[0]
            );
          }
          global.display.get_focus_window = function () {
            return targetWin;
          };
          focusMethod = hint ? "hint_override" : "display_override";
          if (alsoActivate) {
            try {
              targetWin.focus(global.get_current_time());
            } catch (e) {}
          }
        }

        try {
          ext.extWm.command(action);
          return "OK_" + focusMethod;
        } finally {
          global.display.get_focus_window = origFn;
        }
      } catch (e) {
        return "Error: " + e.message;
      }
    },

    // was move_window_to_workspace (creates the target workspace if needed)
    moveWindowToWorkspace(wsIndex) {
      try {
        const wsMgr = global.workspace_manager;
        const ws = wsMgr.get_active_workspace();
        const windows = ws.list_windows();
        if (windows.length === 0) return "No windows";
        while (wsMgr.get_n_workspaces() <= wsIndex) {
          wsMgr.append_new_workspace(false, global.get_current_time());
        }
        windows[0].change_workspace_by_index(wsIndex, false);
        return "OK";
      } catch (e) {
        return "Error: " + e.message;
      }
    },

    // was get_active_workspace_index (no try/catch)
    getActiveWorkspaceIndex() {
      return String(global.workspace_manager.get_active_workspace_index());
    },

    // was get_workspace_count (no try/catch)
    getWorkspaceCount() {
      return String(global.workspace_manager.get_n_workspaces());
    },

    // was is_workspace_tiling_skipped (reads the 'workspace-skip-tile' setting CSV)
    isWorkspaceTilingSkipped(wsIndex) {
      try {
        const ext = forgeExt();
        if (!ext) return "false";
        const skipStr = ext.settings.get_string("workspace-skip-tile");
        if (!skipStr) return "false";
        const indices = skipStr.split(",");
        for (let i = 0; i < indices.length; i++) {
          if (indices[i].trim() === String(wsIndex)) return "true";
        }
        return "false";
      } catch (e) {
        return "false";
      }
    },

    // --- Virtual input + overlay (folded in from shell_proxy.py, forge-9q3) --------------------
    // These were three separate globalThis injections (devices, overlay) parallel to this
    // bridge. They now ride the SAME inject-once bridge install. Both are LAZY and idempotent:
    // creation happens on first use (NOT at install), so the universally-run install can't be
    // broken by a not-yet-ready Clutter seat. The thin Python callers (simulate_*,
    // _render_overlay, and clean_workspace for the devices) invoke these.

    // Create + cache the Clutter virtual keyboard/pointer in globalThis (once). The per-press
    // notify_* sequences are still built in Python (they vary per call); this only owns device
    // creation. Wrapped so a seat that isn't ready returns a sentinel instead of throwing.
    ensureVirtualDevices() {
      try {
        // GNOME 51 removed Clutter.get_default_backend() (use the stage context).
        const backend =
          typeof Clutter.get_default_backend === "function"
            ? Clutter.get_default_backend()
            : global.stage.context.get_backend();
        const seat = backend.get_default_seat();
        if (!globalThis._forgeTestVKbd) {
          globalThis._forgeTestVKbd = seat.create_virtual_device(
            Clutter.InputDeviceType.KEYBOARD_DEVICE
          );
        }
        if (!globalThis._forgeTestVMouse) {
          globalThis._forgeTestVMouse = seat.create_virtual_device(
            Clutter.InputDeviceType.POINTER_DEVICE
          );
        }
        return "ok";
      } catch (e) {
        return "ERROR: " + e;
      }
    },

    // Run Forge commands `gapMs` apart, each timed from the one before, as a held or quickly
    // repeated shortcut does; commandsDone() says when all have run. Timed in the shell, because
    // separate Evals can arrive further apart than the gaps under test.
    runCommands(actions, gapMs) {
      const wm = forgeExt()?.extWm;
      if (!wm) return "no-wm";
      const left = [...actions];
      globalThis._forgeTestCommands = left;
      const next = () => {
        wm.command(left[0]);
        left.shift();
        if (left.length) GLib.timeout_add(GLib.PRIORITY_DEFAULT, gapMs, next);
        return GLib.SOURCE_REMOVE;
      };
      next();
      return "ok";
    },

    commandsDone() {
      return globalThis._forgeTestCommands.length === 0;
    },

    // Mutter's window grab in progress as {grab: {title, op} | null}. Taken from Mutter's own signals,
    // which the first call starts to follow, not from Forge's record of the grab.
    windowGrab() {
      if (!globalThis._forgeTestGrab) {
        const seen = (globalThis._forgeTestGrab = { grab: null });
        const sides = ["N", "S", "E", "W", "NE", "NW", "SE", "SW"];
        const names = ["MOVING", ...sides.map((side) => `RESIZING_${side}`)];
        global.display.connect("grab-op-begin", (_display, window, op) => {
          const plain = op & ~0x400; // META_GRAB_OP_WINDOW_FLAG_UNCONSTRAINED, not in GJS
          const name = names.find((n) => Meta.GrabOp[n] === plain) ?? String(op);
          seen.grab = { title: window?.get_title() ?? null, op: name };
        });
        global.display.connect("grab-op-end", () => {
          seen.grab = null;
        });
      }
      return JSON.stringify({ grab: globalThis._forgeTestGrab.grab });
    },

    // forge-63y (gh-529): drag-preview leak detector. The preview is an anonymous St.Bin the
    // window manager's grab holds (grab.js preview, no type marker on the actor), created
    // during a drag and destroyed by the grab's release. One still held outside an active
    // grab is a leak; `visible` is the stuck-red-overlay shape the reporter saw.
    getPreviewHintState() {
      try {
        const wm = forgeExt()?.extWm;
        if (!wm || !wm.tree) return JSON.stringify({ error: "Tree not available" });
        const preview = internals.grab(wm).preview;
        const state = { count: 0, visible: 0, nodes: [] };
        if (preview) {
          state.count = 1;
          if (preview.visible) state.visible = 1;
          state.nodes.push(
            `${internals.grab(wm).window?.get_title?.()} state=${internals.grab(wm).state}`
          );
        }
        return JSON.stringify(state);
      } catch (e) {
        return JSON.stringify({ error: String(e) });
      }
    },

    // Focus-correctness probe (Angle 3). The original spec (focusMetaWindow vs
    // get_focus_window) was a tautology — focusMetaWindow IS get_focus_window (window.js:951).
    // Instead: after the tree settles, Mutter's focused window must be the window every
    // tabbed/stacked group around it shows (lastTabFocus), which FocusManager.updateGroupFocus
    // records on every focus path. A divergence is the forge-d5mm class (click/alt-tab focus
    // not reaching the group update) or forge-f8ka (a path that forgets to record it).
    //
    // This is a PURELY STRUCTURAL tree fact, unperturbed by Wayland stacking. (A check via
    // Mutter's sort_windows_by_stacking was prototyped and FALSE-POSITIVED on clean runs —
    // focus-raise races the settle.)
    //
    // CONSERVATIVE: a transient/ambiguous state is NON-violating — null focus (between windows),
    // a window mid-close, a focused window not yet in the tree (fresh spawn / dialog), a
    // non-tiled window, or a group with < 2 tiled children. We only ever assert a positive
    // structural fact. Re-readable (flows through check_with_retry's transient guard).
    // Returns {violations:[{rule,detail,path}]}.
    fuzzFocusMismatch() {
      try {
        const r = root();
        if (!r) return JSON.stringify({ violations: [] });
        // With tiling off nothing renders, so a window that tiles is not recorded as shown
        if (!forgeExt()?.settings?.get_boolean("tiling-mode-enabled")) {
          return JSON.stringify({ violations: [] });
        }
        const fw = global.display.get_focus_window();
        if (!fw) return JSON.stringify({ violations: [] }); // transient null focus
        let alive = false;
        try {
          alive = typeof fw.get_id === "function" && fw.get_id() != null;
        } catch (e) {
          alive = false;
        }
        if (!alive) return JSON.stringify({ violations: [] }); // window mid-close
        const node = firstMatch(r, (n) => n.nodeValue === fw);
        if (!node || !node.parentNode) return JSON.stringify({ violations: [] }); // untracked yet
        if (!node.isTile()) return JSON.stringify({ violations: [] }); // floats aren't recorded
        const violations = [];
        for (const { group } of r.groupMembers(node)) {
          let tiled;
          try {
            tiled = r.getTiledChildren(group.childNodes);
          } catch (e) {
            tiled = [];
          }
          // Which member shows only matters with >= 2.
          if (tiled.length < 2) continue;
          if (group.lastTabFocus !== fw) {
            violations.push({
              rule: "focus-mismatch",
              detail:
                `focused window is not the shown window of its ${group.layout} group ` +
                `(focused ${fw.get_id()}, shown ${group.lastTabFocus?.get_id?.()}, ` +
                `members ${tiled.map((t) => t.nodeValue?.get_id?.()).join(",")})`,
              path: String(group.layout).toLowerCase(),
            });
          }
        }
        return JSON.stringify({ violations });
      } catch (e) {
        // Never let the probe itself fail a session — a thrown probe is not a Forge bug.
        return JSON.stringify({ violations: [] });
      }
    },

    // Frame oracle: a window Forge tiles on the active workspace has its Mutter frame at the
    // slot the last render laid out (node.renderRect). The tree walk above only compares the
    // tree's own rects, so a move that never reached the compositor, or a window something
    // else moved afterwards, passes it.
    //
    // Windows with no exact target are skipped: minimized, fullscreen or maximized (Mutter owns
    // the frame), fixed-size (not resizeable), and one whose minimum size is larger than its
    // slot (Mutter commits the minimum; Mutter 50+ only, older shells expose no minimum, so a
    // frame larger than its slot is skipped there), and, on Wayland before Mutter 49, one
    // behind a fullscreen window: it takes one new size and no more until it shows again, with
    // or without Forge (forge-hml2). Reports nothing while tiling is off, and
    // nothing but {busy:true} while Forge has work pending: the frames are not final yet, so
    // the caller reads again. Re-readable (check_with_retry's transient guard applies).
    // A frame at its slot is also checked against its monitor's work area (slot-off-work-area).
    // Returns {violations:[{rule,detail,path}], busy}, or {error} when the probe itself threw.
    fuzzFrameMismatch() {
      try {
        const ext = forgeExt();
        const wm = ext?.extWm;
        if (!wm || !wm.tree || !ext.settings?.get_boolean("tiling-mode-enabled")) {
          return JSON.stringify({ violations: [], busy: false });
        }
        if (pendingState(wm).busy) return JSON.stringify({ violations: [], busy: true });
        const violations = [];
        const windows = global.workspace_manager.get_active_workspace().list_windows();
        for (const w of windows) {
          const node = wm.findNodeWindow(w);
          if (!node || !node.isTile() || internals.grab(wm).holds(node)) continue;
          const slot = node.renderRect;
          if (!slot || slot.width <= 0 || slot.height <= 0) continue;
          if (w.minimized || w.is_fullscreen() || !w.resizeable) continue;
          const maxFlags = w.get_maximize_flags || w.get_maximized;
          if (maxFlags.call(w)) continue;
          const frame = rect(w.get_frame_rect());
          const show = (r) => `${r.width}x${r.height}+${r.x}+${r.y}`;
          const report = (rule, detail) =>
            violations.push({
              rule,
              detail: `window ${w.get_id()} (${w.get_wm_class()}) ${detail}`,
              path: String(node.parentNode?.layout).toLowerCase(),
            });
          if (sameRect(frame, slot)) {
            // At its slot: the slot itself must be inside the work area of the monitor the
            // window is on, or the layout was computed for a stale or wrong monitor.
            const area = w.get_work_area_current_monitor();
            if (
              slot.x < area.x ||
              slot.y < area.y ||
              slot.x + slot.width > area.x + area.width ||
              slot.y + slot.height > area.y + area.height
            ) {
              report("slot-off-work-area", `slot ${show(slot)}, work area ${show(area)}`);
            }
            continue;
          }
          // get_maximize_flags came with Mutter 49
          const wayland = w.get_client_type() === Meta.WindowClientType.WAYLAND;
          if (wayland && !w.get_maximize_flags && behindFullscreen(w, windows)) continue;
          if (frame.width > slot.width || frame.height > slot.height) {
            if (typeof w.get_min_size !== "function") continue;
            const [hasMin, minW, minH] = w.get_min_size();
            const client = w.frame_rect_to_client_rect(w.get_frame_rect());
            const atLeast = (slotSize, min, extents) =>
              Math.max(slotSize, hasMin && min > 0 ? min + extents : 0);
            if (
              frame.width === atLeast(slot.width, minW, frame.width - client.width) &&
              frame.height === atLeast(slot.height, minH, frame.height - client.height)
            ) {
              continue;
            }
          }
          report("frame-off-slot", `frame ${show(frame)}, slot ${show(slot)}`);
        }
        return JSON.stringify({ violations, busy: false });
      } catch (e) {
        return JSON.stringify({ error: String(e) });
      }
    },

    // Orphaned Forge actors in global.window_group (forge-o4hk). Forge parents two kinds of
    // actor straight into window_group, so a teardown that misses one leaves it there for good:
    //  - title bar strips (St.BoxLayout): each must be the strip of a
    //    stacked or tabbed container reachable from the tree root, and hold only the tabs of
    //    that container's children, each once.
    //  - focus/split borders (St.Bin, window-*-border style classes): each must
    //    be a border (bordersOf) of a live window actor whose Meta.Window the tree still tracks.
    // Structural facts about live actors, not GC timing. With Forge disabled there is no tree,
    // so every such actor is an orphan (the ext_cycle step's post-disable check).
    // Returns {violations:[{rule,detail,path}], decorations, borders} (the counts are of actors
    // found in window_group).
    fuzzOrphanActors() {
      try {
        const r = root();
        const nodes = new Set();
        const tracked = new Set();
        reduceTree(
          r,
          (acc, n) => {
            nodes.add(n);
            if (n.nodeType === "WINDOW" && n.nodeValue) tracked.add(n.nodeValue);
            return { acc };
          },
          null
        );
        const owners = new Map();
        for (const actor of global.get_window_actors()) {
          const borders = bordersOwnedBy(actor);
          if (borders?.focus) owners.set(borders.focus, actor);
          if (borders?.split) owners.set(borders.split, actor);
        }
        const strips = r ? stripOwners(r) : new Map();
        const BORDER_CLASS = /\bwindow-(tiled|stacked|tabbed|floated|split)-border\b/;
        const violations = [];
        let decorations = 0;
        let borders = 0;
        for (const a of global.window_group.get_children()) {
          if (isStrip(a)) {
            decorations++;
            const con = strips.get(a);
            // Up to v2026.12 a split keeps the hidden strip of the group it was
            const spare = con && !r.titleBars && !con.isStackedOrTabbed() && !a.visible;
            if (spare) continue;
            if (!con || !con.isStackedOrTabbed())
              violations.push({
                rule: "orphan-decoration",
                detail: !con
                  ? "strip of no node in the tree"
                  : `strip of a ${con.nodeType} ${con.layout} node`,
                path: "window_group",
              });
            else {
              const own = con.childNodes.map((n) => internals.tabOf(r, n)).filter(Boolean);
              const stray = a.get_children().filter((tab) => !own.includes(tab)).length;
              if (r.titleBars && (stray || new Set(own).size !== own.length))
                violations.push({
                  rule: "orphan-decoration",
                  detail: `${stray} tab(s) on a strip belong to no child of its container`,
                  path: "window_group",
                });
            }
            continue;
          }
          const cls = a.get_style_class_name ? a.get_style_class_name() : null;
          if (!cls || !BORDER_CLASS.test(cls)) continue;
          borders++;
          const owner = owners.get(a);
          let mw = null;
          try {
            mw = owner ? owner.get_meta_window() : null;
          } catch (e) {
            mw = null;
          }
          if (!mw || !tracked.has(mw))
            violations.push({
              rule: "orphan-decoration",
              detail: !owner
                ? `border (${cls}) owned by no window actor`
                : `border (${cls}) of a window the tree no longer tracks`,
              path: "window_group",
            });
        }
        return JSON.stringify({ violations, decorations, borders });
      } catch (e) {
        // A thrown probe is not a Forge bug; never fail a session on it.
        return JSON.stringify({ violations: [], error: String(e) });
      }
    },

    // Disable/enable Forge the way the Extensions app does (the fuzzer's ext_cycle step,
    // forge-o4hk). disableExtension/enableExtension write the enabled-extensions setting and
    // the shell applies it on its own turn, so the caller polls fuzzExtState.
    fuzzExtSetEnabled(enabled) {
      const em = Main.extensionManager;
      return String(enabled ? em.enableExtension(FORGE_UUID) : em.disableExtension(FORGE_UUID));
    },

    // Forge's ExtensionState number, or "-1" when the shell doesn't know the extension.
    fuzzExtState() {
      const forge = Main.extensionManager.lookup(FORGE_UUID);
      return String(forge ? forge.state : -1);
    },

    // Resource-leak METRIC (Angle 3, logged, never a session failure). Consolidates the
    // ALREADY-tracked collections scattered across WindowManager + the tree into one cheap
    // snapshot the engine logs at session end:
    //  - timers: count of LIVE tracked GLib source ids (the set _removeSignals clears). Transient
    //    by nature (come and go), reported for visibility, NOT a non-growth target.
    //  - decorations/tabs: per-node actors counted by walking the tree (titleBars.tabOf /
    //    stripOf). Scale with tabbed/stacked containers and windows, so reported but
    //    NOT a steady-state non-growth target. previewHints: the grab's drop preview (0 or 1).
    // Orphaned actors are a session-failing oracle instead: fuzzOrphanActors.
    fuzzResourceCounts() {
      try {
        const ext = forgeExt();
        const wm = ext && ext.extWm;
        if (!wm) return JSON.stringify({ error: "no-wm" });
        const timers = internals.timerKeys(wm).length;
        let decorations = 0;
        let tabs = 0;
        const previewHints = internals.grab(wm).preview ? 1 : 0;
        const r = root();
        if (r) {
          reduceTree(
            r,
            (acc, n) => {
              if (internals.stripOf(r, n)) decorations += 1;
              if (internals.tabOf(r, n)) tabs += 1;
              return { acc };
            },
            null
          );
        }
        return JSON.stringify({ timers, decorations, tabs, previewHints });
      } catch (e) {
        return JSON.stringify({ error: String(e) });
      }
    },

    // Render the screencast overlay label (forge-eyu): create-if-needed + set text + position +
    // raise + show. Cached on globalThis._forgeTestOverlay so it survives across evals. Parented
    // to uiGroup — NOT addChrome, which would register struts and perturb tiling geometry. Text
    // composition (test name + firing action) stays in the Python caller.
    renderOverlay(text) {
      let o = globalThis._forgeTestOverlay;
      if (!o) {
        o = new St.Label({
          style_class: "forge-e2e-overlay",
          style:
            "background-color:rgba(0,0,0,0.72);color:#ffffff;font-size:20px;" +
            "font-family:monospace;padding:8px 14px;border-radius:8px;",
        });
        o.clutter_text.set_line_wrap(false);
        Main.layoutManager.uiGroup.add_child(o);
        globalThis._forgeTestOverlay = o;
      }
      o.text = text;
      const pm = Main.layoutManager.primaryMonitor;
      o.set_position(pm.x + 20, pm.y + 20);
      Main.layoutManager.uiGroup.set_child_above_sibling(o, null);
      o.show();
      return "ok";
    },

    // Which of the names the unit-test mocks give an object the real one has
    // (framework/mock-contract.json, built by tests/mocks/helpers/shellContract.js).
    // A signal is looked up on the object's GType; `name::*` must also take a
    // detail; `notify::<property>` is checked as the property, since GObject
    // accepts any detail on notify.
    mockContractPresence(obj, members, signals) {
      const GObject = imports.gi.GObject;
      const hasSignal = (signal) => {
        const [name, detail] = signal.split("::");
        if (name === "notify" && detail !== "*") return detail.replace(/-/g, "_") in obj;
        const id = GObject.signal_lookup(name, obj.constructor.$gtype);
        if (!id || detail === undefined) return id !== 0;
        return (GObject.signal_query(id).signal_flags & GObject.SignalFlags.DETAILED) !== 0;
      };
      const present = (names, test) => {
        const result = {};
        for (const name of names) {
          try {
            result[name] = test(name);
          } catch (e) {
            result[name] = false;
          }
        }
        return result;
      };
      return JSON.stringify({
        members: present(members, (name) => typeof obj[name] !== "undefined"),
        signals: present(signals, hasSignal),
      });
    },
  };

  return "ok";
})();
