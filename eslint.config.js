// ESLint flat config with two blocks, each with a distinct global environment:
//
//   1. The extension's own ES-module sources (lib/**, extension.js, prefs.js) — linted under
//      js.configs.recommended plus repo-specific overrides (forge-fhen.3, blocking gate). These
//      `import` their GI namespaces via `gi://`, so those are NOT globals here.
//   2. The E2E test bridge JS (tests/e2e/framework/*.js, forge-mpt) — GJS snippets that run
//      inside gnome-shell's Eval scope (chiefly bridge.js, forge-1gu). Script scope, GI
//      namespaces are ambient globals. Consolidated out of ~40 Python-embedded fragments so
//      they can be linted for syntax/typos.
//
// Prettier handles formatting repo-wide; these blocks add correctness/static-analysis on top.
//
// CommonJS file (the package has no "type":"module"), so ESLint 9 loads it as a flat config.

const js = require("@eslint/js");

// Repo-local rules (forge-fhen.6): structural guards against recurring GNOME
// hazard classes (raw Mutter maximize APIs, untracked signal connects, unguarded
// window derefs, untracked main-loop sources). CommonJS require — this config file is CJS (no "type":"module").
const localRules = {
  "no-raw-maximize-api": require("./eslint-rules/no-raw-maximize-api"),
  "no-raw-window-activation": require("./eslint-rules/no-raw-window-activation"),
  "no-untracked-connect": require("./eslint-rules/no-untracked-connect"),
  "no-untracked-timeout": require("./eslint-rules/no-untracked-timeout"),
  "no-unguarded-window-deref": require("./eslint-rules/no-unguarded-window-deref"),
};

// gnome-shell Eval-scope globals. @girs/* provides TypeScript *typings*, which do nothing for
// ESLint's no-undef — the globals must be declared here explicitly so `global`, `imports`, the
// GI namespaces, etc. resolve as defined rather than flagged. `global` (the gnome-shell global
// object, e.g. global.workspace_manager) is the one the inline /* global Main, globalThis */
// directive in bridge.js omits, so it MUST be listed here. Clutter/St are captured via
// imports.gi in bridge.js (forge-9q3 folded the virtual-input + overlay helpers in); listed
// here so the config is correct whether or not that change has landed.
//
// NOTE: `Main` and `globalThis` are intentionally NOT listed — bridge.js declares them in its
// own `/* global Main, globalThis */` directive, and listing them here too trips no-redeclare.
// Keeping them inline avoids touching bridge.js (forge-mpt is tooling-only); everything the
// inline directive lacks is supplied below.
const gjsGlobals = {
  global: "readonly",
  imports: "readonly",
  Meta: "readonly",
  Clutter: "readonly",
  St: "readonly",
  Gio: "readonly",
  GLib: "readonly",
  log: "readonly",
  logError: "readonly",
  print: "readonly",
  printerr: "readonly",
};

// Ambient globals available to the extension's ES-module sources at runtime under gnome-shell.
// Unlike the e2e bridge (script scope), the extension `import`s its GI namespaces
// (Meta/Clutter/St/...) via `gi://` — so those are NOT globals here and must NOT be listed
// (listing them would mask a genuinely missing import, which is exactly the forge-jnfk class we
// want no-undef to catch). Only the truly ambient host globals belong here.
const extensionGlobals = {
  globalThis: "readonly",
  global: "readonly",
  console: "readonly",
  log: "readonly",
  logError: "readonly",
  imports: "readonly",
  TextEncoder: "readonly",
  TextDecoder: "readonly",
};

// no-restricted-syntax selectors for API GNOME 51 removed: St's `vertical` and
// Clutter.get_default_backend(). Both are reached only through compat.js shims
// (Compat.stBoxOrientation / Compat.getClutterBackend), which is exempted below.
const gnome51Removed = [
  {
    selector:
      "CallExpression[callee.object.name='Clutter'][callee.property.name='get_default_backend']",
    message: "Removed in GNOME 51: use Compat.getClutterBackend().",
  },
  {
    selector:
      "NewExpression[callee.object.name='St'] > ObjectExpression > Property[key.name='vertical']",
    message: "St `vertical` was removed in GNOME 51: spread Compat.stBoxOrientation(vertical).",
  },
  {
    selector: "CallExpression[callee.property.name='set_vertical']",
    message: "St `vertical` was removed in GNOME 51: use Compat.stBoxOrientation(vertical).",
  },
  {
    selector: "AssignmentExpression > MemberExpression.left[property.name='vertical']",
    message: "St `vertical` was removed in GNOME 51: use Compat.stBoxOrientation(vertical).",
  },
];

// What Forge keeps about a Meta.Window is one record, `_forge`, reached only
// through Utils.windowState (to write) or Utils.peekWindowState (to read) and
// forgotten through Utils.resetWindowState, so a new field lands where the
// release resets it, not as another loose expando nothing clears.
const windowStateOwned = [
  {
    selector: "MemberExpression[property.name=/^_forge([A-Z]|$)/]",
    message:
      "Forge's state for a window is its record: use Utils.windowState(metaWindow), and add a field there.",
  },
  {
    // the same for a loose expando without the underscore (forgeNewDialog)
    selector: "MemberExpression[property.name=/^forge[A-Z]/]",
    message:
      "Forge's state for a window is its record: use Utils.windowState(metaWindow), and add a field there.",
  },
  {
    // windowState adds a record to a window that has none, so a read through it
    // sets an expando, which on a finalized wrapper logs a critical
    selector:
      "MemberExpression[object.callee.property.name='windowState']:not(AssignmentExpression > MemberExpression.left)",
    message:
      "To read a window's state use Utils.peekWindowState(metaWindow), which adds no record: windowState is for writing it.",
  },
];

// A window rule's mode compared with "float" or "tile" in the shell outside
// rules.js: rule matching that belongs in rules.js floatDecision
// (docs/dev/hazards.md § 9).
const ruleModeOutsideRules = ["left", "right"].map((side) => ({
  selector: `BinaryExpression[${side}.property.name='mode'][${
    side === "left" ? "right" : "left"
  }.value=/^(float|tile)$/]`,
  message:
    'Match window rules in rules.js (floatDecision), which keeps their precedence: compare a rule\'s mode with "float" or "tile" only there.',
}));

// no-restricted-syntax selectors for the workspace-index class (forge-l1qb.9).
// Mutter renumbers workspaces on a removal or reorder without a per-window signal,
// so a node or map keyed by a workspace index goes stale (forge-zky9, forge-gw2c,
// forge-2s5b). Workspace nodes hold their Meta.Workspace and monitor nodes carry
// monitorIndex: find them with Tree.workspaceNode / Tree.monitorNode, and key a
// map by the Meta.Workspace. Indices belong only to GSettings and display names.
const workspaceIndexKeys = [
  {
    selector: "TemplateLiteral[quasis.0.value.raw=/^(ws|mo)$/]",
    message:
      "Don't build ws{n}/mo{m}ws{n} keys: find the node with tree.workspaceNode(workspace) or tree.monitorNode(workspace, monitorIndex).",
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(findNode|getNodeByValue)$/][arguments.0.type=/^(Literal|TemplateLiteral|BinaryExpression)$/]",
    message:
      "Nodes are found by object, not by a string key: use tree.workspaceNode / tree.monitorNode for workspace and monitor nodes.",
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(get|set|has|delete)$/][arguments.0.callee.property.name=/^(index|get_active_workspace_index)$/]",
    message:
      "Mutter renumbers workspaces without per-window signals, so key by the Meta.Workspace, not its index.",
  },
];

// no-restricted-syntax selectors for the tree-surgery class (forge-l1qb.6). A node
// leaves its container through Tree.detach, which settles what it leaves (empty
// containers, shares, a group of one tab, a container chain) in one place, and
// goes back in through Tree.attach. Outside tree.js nothing calls removeChild,
// appendChild or insertBefore, writes a node's parentNode or childNodes, or holds
// childNodes in a variable (where a mutating call would pass unseen), so no
// caller repeats part of that clean-up or skips it.
const treeLinkMessage = "Only tree.js links nodes: move a node with Tree.detach and Tree.attach.";
const treeOwned = [
  {
    selector: "CallExpression[callee.property.name='removeChild']",
    message:
      "A node leaves its container through Tree.detach (or Tree.removeNode), which settles what it leaves: only tree.js calls removeChild.",
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left[property.name=/^(parentNode|childNodes|_parent|_nodes)$/]",
    message: treeLinkMessage,
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left[object.property.name=/^(childNodes|_nodes)$/]",
    message: treeLinkMessage,
  },
  {
    selector:
      "CallExpression[callee.object.property.name=/^(childNodes|_nodes)$/][callee.property.name=/^(push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)$/]",
    message: treeLinkMessage,
  },
  {
    selector: "CallExpression[callee.property.name=/^(appendChild|insertBefore)$/]",
    message: treeLinkMessage,
  },
  {
    selector:
      ":matches(VariableDeclarator > MemberExpression.init, AssignmentExpression > MemberExpression.right)[property.name=/^(childNodes|_nodes)$/]",
    message:
      "Only tree.js links nodes, and a childNodes alias hides a mutating call from this lint: read node.childNodes in place, copy it ([...node.childNodes]), or add a Tree method.",
  },
];

// The grab in progress is one record, WindowManager.grab (lib/extension/grab.js),
// which only grab.js writes (docs/dev/hazards.md § 13). Its fields were spread
// over the window manager and the nodes, and each exit path cleared the ones its
// author thought of (forge-leqs, forge-62ja, forge-h6z9, forge-zr6f, forge-ue92,
// forge-pqmm). A write to a field of the record, to tree.dragged or to a node's
// initRect / pairInitRects elsewhere is a grab field the release does not reset.
const grabWriteMessage =
  "The grab is one record that only grab.js writes: add a Grab method that does it, so release() resets it.";
const grabRecordOwned = [
  {
    selector: "AssignmentExpression > MemberExpression.left[object.property.name='grab']",
    message: grabWriteMessage,
  },
  {
    selector: "AssignmentExpression > MemberExpression.left[object.name='grab']",
    message: grabWriteMessage,
  },
  {
    selector: "UpdateExpression > MemberExpression.argument[object.property.name='grab']",
    message: grabWriteMessage,
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left[property.name=/^(dragged|initRect|pairInitRects)$/]",
    message: grabWriteMessage,
  },
];
// What the grab record replaced, banned everywhere in the shell (grab.js too):
// a loose grab field, the GRAB_TILE mode, or the render freeze flag the MOVE_TILE
// state now is.
const grabOldFieldMessage =
  "Grab state lives in the grab record (grab.js): read WindowManager.grab, tree.dragged or renderFrozen.";
const grabOldFields = [
  {
    selector:
      "MemberExpression[property.name=/^(grabOp|_draggedNodeWindow|nodeWinAtPointer|_grabStartFrame|_grabStartPointer|_manualResizeEndWindow|_freezeRender|_refreezeAfterRender|freezeRender|unfreezeRender|initGrabOp|grabLaidOut|grabbedTabbedAncestors|previewHint|GRAB_TILE|isGrabTile)$/]",
    message: grabOldFieldMessage,
  },
  {
    selector: "MemberExpression[property.name='grabMode']:not([object.name='Utils'])",
    message: grabOldFieldMessage,
  },
];

// The shares of a split follow one rule (docs/dev/hazards.md § 14), which
// Tree.settle keeps after anything that changes which children tile or where
// they are. Each helper that settled part of it (fixShares, takeShare,
// insertChildPercent, the resize's own normalization, a sharePending flag) left
// a gap the next one did not cover (forge-4bgx, forge-svmh, forge-00rh,
// forge-c6zo). A share or a window's mode written outside tree.js is one more.
const shareMessage =
  "Only the tree gives a share: Tree.settle and its verbs (attach, rehome, resetShares, setShares) keep the share rule.";
const modeMessage =
  "Set a window's mode with Tree.setMode: the render's settle then gives or takes its share.";
const shareOwned = [
  {
    selector: "AssignmentExpression > MemberExpression.left[property.name='percent']",
    message: shareMessage,
  },
  {
    selector: "UpdateExpression > MemberExpression.argument[property.name='percent']",
    message: shareMessage,
  },
  {
    selector: "AssignmentExpression > MemberExpression.left[property.name=/^(mode|float|tile)$/]",
    message: modeMessage,
  },
  {
    selector: "MemberExpression[property.name='sharePending']",
    message:
      "sharePending is gone: a tile with no share beside shared ones is new there, and Tree.settle gives it one.",
  },
];

// Tree.resetShares evens out a container, sizes the user set included. Only a
// layout command asks for that: a move and a drop called it too, and wiped the
// sizes of the windows they left alone (forge-f0ci). In the tree, only a group
// that ends or is rebuilt after a reload does.
const evenShares = [
  {
    selector:
      "CallExpression[callee.property.name='resetShares']:not(MethodDefinition[key.name=/^(toggleWorkspaceMonocle|_exitGroup|_rebuildGroup|restoreLayoutGroups)$/] *)",
    message:
      "resetShares wipes the user's sizes, so only a layout command calls it. A window that arrives gets its share without it.",
  },
];

// The title bars' actors belong to lib/extension/title-bars.js alone: a tab or
// strip actor kept on a tree node outlived its destroy or its container in one
// path after another (forge-v2yz, forge-6asv, forge-gdsz, forge-21xq,
// forge-tlhk). A node holds none, and nothing outside title-bars.js reaches into
// its strips; TitleBars.tabOf and stripOf give an actor to use at once, not keep.
const titleBarMessage =
  "Tab and strip actors belong to title-bars.js: read one with tree.titleBars.tabOf / stripOf and keep none.";
const titleBarsOwned = [
  {
    selector: "MemberExpression[property.name=/^_?(tab|decoration|strip)(Actor|Rep|App)?$/]",
    message: titleBarMessage,
  },
  {
    selector: "MemberExpression[property.name='_strips']",
    message: titleBarMessage,
  },
  {
    selector:
      "AssignmentExpression[left.type='MemberExpression'] > CallExpression.right[callee.property.name=/^(tabOf|stripOf)$/]",
    message: titleBarMessage,
  },
];
// A window's focus and split borders belong to DecorationManager the same way: a
// border kept on the window actor stayed in window_group when the window went
// by a path that did not remove it.
const bordersOwned = [
  {
    selector: "MemberExpression[property.name=/^_?(border|splitBorder|_borders)$/]",
    message:
      "Border actors belong to decoration.js: read one with decorationManager.bordersOf and keep none.",
  },
];
// A node is built and moved without an actor of its own but its scaffold St.Bin,
// so the tree builds nothing else.
const actorsInTree = [
  {
    selector:
      "NewExpression[callee.object.name=/^(St|Clutter)$/]:not([callee.property.name='Bin'])",
    message: "The tree builds no title bar actor: title-bars.js does, from the tree.",
  },
];

// The layout's arithmetic is lib/extension/arrange.js, where the property tests
// (tests/unit/extension/arrange.test.js) check that sizes sum to their
// container, slots tile it and drop zones cover the frame (docs/dev/hazards.md
// § 15). A rounding in the tree or the window manager is layout arithmetic
// those tests do not see.
const roundingOutsideArrange = [
  {
    selector: "MemberExpression[object.name='Math'][property.name=/^(floor|round|ceil|trunc)$/]",
    message:
      "Layout arithmetic belongs in arrange.js, which the property tests check: add a function there.",
  },
];

// Every guard above, by name. A config block that sets no-restricted-syntax
// replaces what an earlier block set for the same file, so a block that listed
// its guards by hand silently dropped the ones it forgot. Each block builds its
// rule here instead: every guard but the ones it is exempt from (a class's owner
// omits that class's guard), plus selectors of its own. Adding a guard is one
// entry, and tests/unit/eslint-rules/shell-guards.test.js asserts which file is
// exempt from which.
const shellGuards = {
  gnome51Removed,
  windowStateOwned,
  ruleModeOutsideRules,
  workspaceIndexKeys,
  treeOwned,
  grabRecordOwned,
  grabOldFields,
  shareOwned,
  evenShares,
  titleBarsOwned,
  bordersOwned,
};

function restrictedSyntax({ exempt = [], extra = [] } = {}) {
  for (const name of exempt) {
    if (!(name in shellGuards)) throw new Error(`eslint.config.js: no guard named ${name}`);
  }
  const guards = Object.entries(shellGuards).filter(([name]) => !exempt.includes(name));
  return ["error", ...extra, ...guards.flatMap(([, selectors]) => selectors)];
}

module.exports = [
  {
    // Lint for the extension's own ES-module sources under js.configs.recommended plus the
    // repo-specific overrides below (forge-fhen.3 — blocking gate). recommended covers the
    // missing-import / use-before-init / dead-code classes (forge-jnfk, forge-3jx9) that were the
    // original advisory scope, and adds the rest of the correctness set; the overrides tune the
    // handful of rules whose defaults are too strict for this codebase's idioms.
    files: ["lib/**/*.js", "extension.js", "prefs.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: extensionGlobals,
    },
    plugins: {
      // forge-fhen.6: inline plugin object exposing the repo-local rules under
      // the `local/` namespace.
      local: { rules: localRules },
    },
    rules: {
      // recommended first; the tuned overrides below take precedence (later keys win). `no-undef`
      // is part of recommended, so it is no longer listed explicitly.
      ...js.configs.recommended.rules,
      // classes:false — a method referencing a class declared later in the same module is
      // runtime-safe (the method runs after module load); flagging it is a false positive.
      // variables:true still catches genuine read-before-declaration (the forge-3jx9 class).
      "no-use-before-define": ["error", { functions: false, classes: false, variables: true }],
      // `_`-prefixed names are the repo's intentional-throwaway convention.
      "no-unused-vars": ["error", { caughtErrors: "none", args: "none", varsIgnorePattern: "^_" }],
      // `cond && obj.method()` / ternary side-effects are an idiomatic guard here (window.js:483).
      "no-unused-expressions": ["error", { allowShortCircuit: true, allowTernary: true }],
      "no-import-assign": "error",
      // forge-fhen.6 repo-local structural guards. Promoted to blocking `error`
      // in forge-fhen.12 once the extension tree was clean.
      "local/no-raw-maximize-api": "error",
      "local/no-untracked-connect": "error",
      "local/no-untracked-timeout": "error",
      "local/no-unguarded-window-deref": "error",
      "local/no-raw-window-activation": "error",
      "no-restricted-syntax": restrictedSyntax(),
    },
  },
  {
    // The tree's owner links its nodes and gives their shares
    files: ["lib/extension/tree.js"],
    rules: {
      "no-restricted-syntax": restrictedSyntax({
        exempt: ["treeOwned", "shareOwned"],
        extra: [...roundingOutsideArrange, ...actorsInTree],
      }),
    },
  },
  {
    // The layout commands
    files: ["lib/extension/command.js"],
    rules: { "no-restricted-syntax": restrictedSyntax({ exempt: ["evenShares"] }) },
  },
  {
    // The title bars' owner
    files: ["lib/extension/title-bars.js"],
    rules: { "no-restricted-syntax": restrictedSyntax({ exempt: ["titleBarsOwned"] }) },
  },
  {
    // The window manager places windows with the layout's numbers
    files: ["lib/extension/window.js"],
    rules: { "no-restricted-syntax": restrictedSyntax({ extra: roundingOutsideArrange }) },
  },
  {
    // The borders' owner
    files: ["lib/extension/decoration.js"],
    rules: { "no-restricted-syntax": restrictedSyntax({ exempt: ["bordersOwned"] }) },
  },
  {
    // The window state record's owner
    files: ["lib/extension/utils.js"],
    rules: { "no-restricted-syntax": restrictedSyntax({ exempt: ["windowStateOwned"] }) },
  },
  {
    // The grab record's owner
    files: ["lib/extension/grab.js"],
    rules: { "no-restricted-syntax": restrictedSyntax({ exempt: ["grabRecordOwned"] }) },
  },
  {
    // rules.js is a plain function of its arguments, so the tests run it as a
    // table without a shell: it imports nothing and reads no shell global.
    files: ["lib/extension/rules.js"],
    rules: {
      "no-restricted-syntax": restrictedSyntax({
        exempt: ["ruleModeOutsideRules"],
        extra: [
          {
            selector: "ImportDeclaration, ImportExpression",
            message: "rules.js imports nothing: the window manager passes it the facts it reads.",
          },
        ],
      }),
      "no-restricted-globals": ["error", "global", "imports"],
    },
  },
  {
    // arrange.js is the layout arithmetic, numbers and rects in and out, so
    // the tests check it as properties without a shell: it imports nothing and
    // reads no shell global.
    files: ["lib/extension/arrange.js"],
    rules: {
      "no-restricted-syntax": restrictedSyntax({
        extra: [
          {
            selector: "ImportDeclaration, ImportExpression",
            message:
              "arrange.js imports nothing: the tree passes it the sizes, shares and settings it reads.",
          },
        ],
      }),
      "no-restricted-globals": ["error", "global", "imports"],
    },
  },
  {
    // The GNOME 51 shims call what GNOME 51 removed on the releases that have it
    files: ["lib/extension/compat.js"],
    rules: { "no-restricted-syntax": restrictedSyntax({ exempt: ["gnome51Removed"] }) },
  },
  {
    // forge-fhen.12: no-untracked-connect targets the disable()-leak class, which
    // only exists in the long-lived shell process. Prefs is a separate GTK4
    // process torn down wholesale on window close, so an un-disconnected handler
    // there is not a leak — exempt the prefs sources rather than add ceremony.
    files: ["lib/prefs/**/*.js", "prefs.js"],
    rules: {
      "local/no-untracked-connect": "off",
    },
  },
  {
    // connectObject/disconnectObject are added to GObject.Object by the shell's
    // misc/signalTracker.js, which the prefs process never loads, so a call there
    // throws "not a function". lib/shared is imported by prefs too. Their
    // GObject.Object typing (types/signal-tracker.d.mts) can't tell the processes
    // apart, so this is what catches it. Prefs and lib/shared match no window
    // against the rules (sortFloatOverrides lists the user's float rules), so the
    // rule-mode guard is for the shell's own code.
    files: ["lib/prefs/**/*.js", "prefs.js", "lib/shared/**/*.js"],
    rules: {
      "no-restricted-syntax": restrictedSyntax({
        exempt: ["ruleModeOutsideRules"],
        extra: [
          {
            selector: "CallExpression[callee.property.name=/^(connectObject|disconnectObject)$/]",
            message:
              "connectObject/disconnectObject exist only in the shell process (signalTracker.js), not in prefs: keep the handler id and disconnect() it.",
          },
        ],
      }),
    },
  },
  {
    files: ["tests/e2e/framework/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      // GJS Eval scope is script, not module — bridge.js is an IIFE, not an ES module.
      sourceType: "script",
      globals: gjsGlobals,
    },
    rules: {
      ...js.configs.recommended.rules,
      // Unused catch bindings (`catch (e) { return "false"; }`) are a common GJS idiom in the
      // bridge; ESLint 9 flags them by default (caughtErrors: "all"). Keep real unused-variable
      // detection, just not for catch params.
      "no-unused-vars": ["error", { caughtErrors: "none" }],
      // Empty `catch (e) {}` (best-effort cleanup that intentionally swallows) is also idiomatic
      // here; allow the empty catch but keep no-empty for every other empty block.
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
];
