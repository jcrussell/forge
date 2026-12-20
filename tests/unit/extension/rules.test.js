import { describe, it, expect } from "vitest";
import { floatDecision, isClassTileRule } from "../../../lib/extension/rules.js";

// rules.js decides whether a window floats from plain facts (the window manager
// gathers them in _windowFacts), so the precedence of docs/user/rules.md and
// what each kind of rule matches are a table here, with no shell.

/** An ordinary resizable app window. */
const normal = (facts = {}) => ({
  wmClass: "Google-chrome",
  title: "Standup | Microsoft Teams",
  id: 7,
  dialog: false,
  transient: false,
  above: false,
  sticky: false,
  fixedSize: false,
  ...facts,
});

const classTile = { mode: "tile", wmClass: "Google-chrome" };
const classFloat = { mode: "float", wmClass: "Google-chrome" };
const titleTile = { mode: "tile", wmTitle: "Standup" };
const titleFloat = { mode: "float", wmTitle: "Microsoft Teams" };
const idTile = { mode: "tile", wmClass: "Google-chrome", wmId: 7 };
const idFloat = { mode: "float", wmClass: "Google-chrome", wmId: 7 };

describe("rules.js floatDecision: precedence", () => {
  it.each([
    // [what, window facts, rules, exempt, reason]
    ["an ordinary window tiles", {}, [], false, "default-tile"],
    ["a dialog floats", { dialog: true }, [], true, "role"],
    ["a transient floats", { transient: true }, [], true, "role"],
    ["a window with no class floats", { wmClass: null }, [], true, "role"],
    ["a window with an empty class floats (Wayland)", { wmClass: "" }, [], true, "role"],
    ["a window with no title floats", { title: null }, [], true, "role"],
    ["a window with an empty title floats", { title: "" }, [], true, "role"],
    ["a window the user pinned on top floats", { above: true }, [], true, "role"],
    ["a window the user pinned to every workspace floats", { sticky: true }, [], true, "role"],
    ["a fixed-size window floats", { fixedSize: true }, [], true, "fixed-size"],
    ["a class float rule floats", {}, [classFloat], true, "float-rule"],
    ["a class tile rule tiles", {}, [classTile], false, "class-tile-rule"],
    // Bug #294: a class tile rule tiles a fixed-size normal window.
    [
      "a class tile rule beats a fixed size",
      { fixedSize: true },
      [classTile],
      false,
      "class-tile-rule",
    ],
    [
      "a class tile rule beats a class float rule",
      {},
      [classFloat, classTile],
      false,
      "class-tile-rule",
    ],
    // forge-jbkg: a class tile rule leaves the app's dialogs floating.
    ["a class tile rule leaves a dialog floating", { dialog: true }, [classTile], true, "role"],
    [
      "a class tile rule leaves a transient floating",
      { transient: true },
      [classTile],
      true,
      "role",
    ],
    // forge-jbkg: a title or per-window tile rule tiles even a dialog.
    [
      "a title tile rule tiles a dialog",
      { dialog: true },
      [titleTile],
      false,
      "specific-tile-rule",
    ],
    [
      "a per-window tile rule tiles a dialog",
      { dialog: true },
      [idTile],
      false,
      "specific-tile-rule",
    ],
    [
      "a title tile rule beats a title float rule",
      {},
      [titleFloat, titleTile],
      false,
      "specific-tile-rule",
    ],
    // forge-11k: a title float rule (Picture-in-Picture) beats a class tile rule.
    [
      "a title float rule beats a class tile rule",
      {},
      [classTile, titleFloat],
      true,
      "specific-float-rule",
    ],
    [
      "a per-window float rule beats a class tile rule",
      {},
      [classTile, idFloat],
      true,
      "specific-float-rule",
    ],
  ])("%s", (_what, facts, rules, exempt, reason) => {
    expect(floatDecision(normal(facts), rules)).toMatchObject({ exempt, reason });
  });

  it("returns the matched tile rules, then the float rules, in list order", () => {
    const other = { mode: "float", wmClass: "Firefox" };
    const rules = [titleFloat, other, classFloat, classTile, titleTile];

    expect(floatDecision(normal(), rules).matchedRules).toEqual([
      classTile,
      titleTile,
      titleFloat,
      classFloat,
    ]);
  });
});

describe("rules.js floatDecision: what a rule matches", () => {
  const matches = (rule, facts = {}) =>
    floatDecision(normal(facts), [rule]).matchedRules.includes(rule);

  it.each([
    // [what, rule, window facts, matches]
    ["a class names the window's exactly", classFloat, {}, true],
    ["a class is not a substring match", { mode: "float", wmClass: "Google" }, {}, false],
    ["a comma list of classes", { mode: "float", wmClass: "Firefox, Google-chrome" }, {}, true],
    ["a class rule needs a class", classFloat, { wmClass: null }, false],
    ["a float title is case-insensitive", { mode: "float", wmTitle: "microsoft teams" }, {}, true],
    ["a float title pattern list", { mode: "float", wmTitle: "Zoom,Teams" }, {}, true],
    ["a float title !pattern is not in the title", { mode: "float", wmTitle: "!Zoom" }, {}, true],
    ["a float title !pattern in the title", { mode: "float", wmTitle: "!Teams" }, {}, false],
    ['a float title " " matches only " "', { mode: "float", wmTitle: " " }, {}, false],
    ['a float title " " matches " "', { mode: "float", wmTitle: " " }, { title: " " }, true],
    ["a float title needs a title", { mode: "float", wmTitle: "!Zoom" }, { title: null }, false],
    // forge-n29i: a float rule with a title and no class matches on its title.
    ["a classless float title", titleFloat, { wmClass: "Firefox" }, true],
    ["a float class and title need both", { ...classFloat, wmTitle: "Zoom" }, {}, false],
    // Bug #172: a per-window float rule needs its id and its class.
    ["a per-window float rule", idFloat, {}, true],
    ["a per-window float rule of another id", idFloat, { id: 8 }, false],
    ["a per-window float rule needs its class", { mode: "float", wmId: 7 }, {}, false],
    ["a tile title is case-sensitive", { mode: "tile", wmTitle: "standup" }, {}, false],
    ["a tile title is a substring", titleTile, {}, true],
    ["a tile rule needs every criterion", { ...classTile, wmTitle: "Zoom" }, {}, false],
    ["a per-window tile rule", { mode: "tile", wmId: 7 }, {}, true],
    ["a per-window tile rule of another id", { mode: "tile", wmId: 7 }, { id: 8 }, false],
    ["a float rule with no criteria matches nothing", { mode: "float" }, {}, false],
    ["a tile rule with no criteria matches nothing", { mode: "tile" }, {}, false],
    [
      "a rule of another mode matches nothing",
      { mode: "other", wmClass: "Google-chrome" },
      {},
      false,
    ],
  ])("%s", (_what, rule, facts, expected) => {
    expect(matches(rule, facts)).toBe(expected);
  });
});

describe("rules.js isClassTileRule", () => {
  it.each([
    [classTile, true],
    [classFloat, false],
    [{ mode: "tile", wmClass: "Google-chrome,Firefox" }, false],
    [{ ...classTile, wmTitle: "Standup" }, false],
    [idTile, false],
  ])("%o is the class tile rule for Google-chrome: %s", (rule, expected) => {
    expect(isClassTileRule(rule, "Google-chrome")).toBe(expected);
  });
});
