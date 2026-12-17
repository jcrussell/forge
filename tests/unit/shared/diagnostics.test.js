import { describe, it, expect } from "vitest";
import { buildDiagnostics } from "../../../lib/shared/diagnostics.js";

const bundledTile = { wmClass: "Google-chrome", mode: "tile" };
const bundledPip = { wmTitle: "Picture-in-Picture", mode: "float" };
const userFloat = { wmTitle: "Microsoft Teams", mode: "float" };

const win = (id, title, matchedRules = []) => ({
  id,
  wmClass: "Google-chrome",
  title,
  decision: { exempt: false, reason: "class-tile-rule", matchedRules },
});

const facts = (overrides = {}) => ({
  meta: { session: "wayland" },
  bundledRules: [bundledTile, bundledPip],
  settings: {
    appearance: { "window-gap-size": 8 },
    other: { "launch-app-command": "alacritty -e ssh me@host", "resize-amount": 20 },
    bindings: { "focus-border-toggle": ["<Super>b"] },
  },
  tree: {
    type: "ROOT",
    children: [
      {
        type: "CON",
        layout: "HSPLIT",
        children: [
          { type: "WINDOW", mode: "TILE", window: win(37, "Q4 layoffs plan"), children: [] },
          {
            type: "WINDOW",
            mode: "TILE",
            window: win(41, "Standup | Microsoft Teams", [bundledTile, userFloat]),
            children: [],
          },
        ],
      },
    ],
  },
  untrackedWindows: [win(50, "Bank statement.pdf")],
  ...overrides,
});

describe("buildDiagnostics", () => {
  it("leaves no window title or user rule title text in the snapshot", () => {
    const { snapshot } = buildDiagnostics(facts());
    const json = JSON.stringify(snapshot);

    for (const text of ["Q4 layoffs", "Standup", "Microsoft Teams", "Bank statement"]) {
      expect(json).not.toContain(text);
    }
  });

  it("names each title placeholder after its window id and maps it privately", () => {
    const { snapshot, privateMap } = buildDiagnostics(facts());
    const [first, second] = snapshot.tree.children[0].children;

    expect(first.window.title).toBe("title-37");
    expect(second.window.title).toBe("title-41");
    expect(snapshot.untrackedWindows[0].title).toBe("title-50");
    expect(privateMap.windowTitles).toEqual({
      37: "Q4 layoffs plan",
      41: "Standup | Microsoft Teams",
      50: "Bank statement.pdf",
    });
  });

  it.each([[""], [null]])("keeps a %j title, which Forge floats on", (title) => {
    const tree = { type: "WINDOW", window: win(7, title), children: [] };
    const { snapshot, privateMap } = buildDiagnostics(facts({ tree, untrackedWindows: [] }));

    expect(snapshot.tree.window.title).toBe(title);
    expect(privateMap.windowTitles).toEqual({});
  });

  it("keeps bundled rules and replaces the title text of the user's own", () => {
    const { snapshot, privateMap } = buildDiagnostics(facts());
    const rules = snapshot.tree.children[0].children[1].window.decision.matchedRules;

    expect(rules).toEqual([
      { rule: bundledTile, source: "bundled" },
      { rule: { wmTitle: "rule-title-1", mode: "float" }, source: "user" },
    ]);
    expect(privateMap.ruleTitles).toEqual({ "rule-title-1": "Microsoft Teams" });
  });

  it("writes only the fields Forge matches a rule on", () => {
    const noted = { wmClass: "Slack", mode: "float", comment: "work chat with Dana" };
    const tree = { type: "WINDOW", window: win(3, "a", [noted]), children: [] };
    const { snapshot } = buildDiagnostics(facts({ tree, untrackedWindows: [] }));

    expect(JSON.stringify(snapshot)).not.toContain("Dana");
    expect(snapshot.tree.window.decision.matchedRules[0].rule).toEqual({
      wmClass: "Slack",
      mode: "float",
    });
  });

  it("gives the same rule text the same placeholder", () => {
    const tree = {
      type: "CON",
      children: [
        { type: "WINDOW", window: win(1, "a", [userFloat]), children: [] },
        { type: "WINDOW", window: win(2, "b", [userFloat]), children: [] },
      ],
    };
    const { privateMap } = buildDiagnostics(facts({ tree }));

    expect(privateMap.ruleTitles).toEqual({ "rule-title-1": "Microsoft Teams" });
  });

  it("drops the app launch command and keeps the other changed settings", () => {
    const { snapshot } = buildDiagnostics(facts());

    expect(snapshot.settings).toEqual({
      appearance: { "window-gap-size": 8 },
      other: { "resize-amount": 20 },
      bindings: { "focus-border-toggle": ["<Super>b"] },
    });
    expect(JSON.stringify(snapshot)).not.toContain("ssh me@host");
  });

  it("copies the plain fields and leaves the facts untouched", () => {
    const input = facts();
    const before = JSON.stringify(input);
    const { snapshot } = buildDiagnostics(input);

    expect(snapshot.meta).toEqual({ session: "wayland" });
    expect(snapshot).not.toHaveProperty("bundledRules");
    expect(JSON.stringify(input)).toBe(before);
  });
});
