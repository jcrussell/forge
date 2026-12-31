import { describe, it, expect, afterEach } from "vitest";
import { LayoutScreen, WORK_AREA } from "../../mocks/helpers/layoutScreen.js";

/**
 * Where every window of a layout is, to the pixel, and which way splits run
 * (docs/user/layouts.md). LAYOUTS and ROWS are frames recorded in a real GNOME Shell
 * with Forge v2026.12: x,y widthxheight of each window.
 */
const SETTINGS = {
  default: {},
  "gap 0": { "window-gap-size": 0 },
  "gap 32": { "window-gap-size": 8, "window-gap-size-increment": 4 },
  margins: {
    "window-margin-left": 11,
    "window-margin-right": 20,
    "window-margin-top": 30,
    "window-margin-bottom": 45,
  },
  "bars at the bottom": { "tab-position": "bottom", "stacked-tab-bar-height": 20 },
  "tall bars": { "stacked-tab-bar-height": 80 },
  "no bars": { "showtab-decoration-enabled": false },
};

const LAYOUTS = {
  "H[A V[B H[C D]]]": {
    default: "A 8,40 948x1032  B 964,40 948x512  C 964,560 470x512  D 1442,560 470x512",
    "gap 0": "A 0,32 960x1048  B 960,32 960x524  C 960,556 480x524  D 1440,556 480x524",
    "gap 32": "A 64,96 864x920  B 992,96 864x428  C 992,588 400x428  D 1456,588 400x428",
    margins: "A 19,70 932x957  B 959,70 933x474  C 959,552 462x475  D 1429,552 463x475",
    "bars at the bottom":
      "A 8,40 948x1032  B 964,40 948x512  C 964,560 470x512  D 1442,560 470x512",
    "tall bars": "A 8,40 948x1032  B 964,40 948x512  C 964,560 470x512  D 1442,560 470x512",
    "no bars": "A 8,40 948x1032  B 964,40 948x512  C 964,560 470x512  D 1442,560 470x512",
  },
  "V[H[A B C] H[D V[E F]]]": {
    default:
      "A 8,40 629x512  B 645,40 629x512  C 1282,40 630x512  D 8,560 948x512  E 964,560 948x252  F 964,820 948x252",
    "gap 0":
      "A 0,32 640x524  B 640,32 640x524  C 1280,32 640x524  D 0,556 960x524  E 960,556 960x262  F 960,818 960x262",
    "gap 32":
      "A 64,96 554x428  B 682,96 554x428  C 1300,96 556x428  D 64,588 864x428  E 992,588 864x182  F 992,834 864x182",
    margins:
      "A 19,70 619x474  B 646,70 619x474  C 1273,70 619x474  D 19,552 932x475  E 959,552 933x233  F 959,793 933x234",
    "bars at the bottom":
      "A 8,40 629x512  B 645,40 629x512  C 1282,40 630x512  D 8,560 948x512  E 964,560 948x252  F 964,820 948x252",
    "tall bars":
      "A 8,40 629x512  B 645,40 629x512  C 1282,40 630x512  D 8,560 948x512  E 964,560 948x252  F 964,820 948x252",
    "no bars":
      "A 8,40 629x512  B 645,40 629x512  C 1282,40 630x512  D 8,560 948x512  E 964,560 948x252  F 964,820 948x252",
  },
  "H[T[A B] V[C D E]]": {
    default:
      "A 8,75 948x997  B 8,75 948x997  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
    "gap 0":
      "A 0,67 960x1013  B 0,67 960x1013  C 960,32 960x349  D 960,381 960x349  E 960,730 960x350",
    "gap 32":
      "A 64,131 864x885  B 64,131 864x885  C 992,96 864x264  D 992,424 864x264  E 992,752 864x264",
    margins:
      "A 19,105 932x922  B 19,105 932x922  C 959,70 933x313  D 959,391 933x313  E 959,712 933x315",
    "bars at the bottom":
      "A 8,40 948x1012  B 8,40 948x1012  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
    "tall bars":
      "A 8,120 948x952  B 8,120 948x952  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
    "no bars":
      "A 8,40 948x1032  B 8,40 948x1032  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
  },
  "V[S[A B C] T[D E]]": {
    default:
      "A 8,145 1904x407  B 8,145 1904x407  C 8,145 1904x407  D 8,595 1904x477  E 8,595 1904x477",
    "gap 0":
      "A 0,137 1920x419  B 0,137 1920x419  C 0,137 1920x419  D 0,591 1920x489  E 0,591 1920x489",
    "gap 32":
      "A 64,201 1792x323  B 64,201 1792x323  C 64,201 1792x323  D 64,623 1792x393  E 64,623 1792x393",
    margins:
      "A 19,175 1873x369  B 19,175 1873x369  C 19,175 1873x369  D 19,587 1873x440  E 19,587 1873x440",
    "bars at the bottom":
      "A 8,40 1904x452  B 8,40 1904x452  C 8,40 1904x452  D 8,560 1904x492  E 8,560 1904x492",
    "tall bars":
      "A 8,280 1904x272  B 8,280 1904x272  C 8,280 1904x272  D 8,640 1904x432  E 8,640 1904x432",
    "no bars":
      "A 8,40 1904x512  B 8,40 1904x512  C 8,40 1904x512  D 8,560 1904x512  E 8,560 1904x512",
  },
  "H[A T[B V[C D]]]": {
    default: "A 8,40 948x1032  B 964,75 948x997  C 964,75 948x494  D 964,577 948x495",
    "gap 0": "A 0,32 960x1048  B 960,67 960x1013  C 960,67 960x506  D 960,573 960x507",
    "gap 32": "A 64,96 864x920  B 992,131 864x885  C 992,131 864x410  D 992,605 864x411",
    margins: "A 19,70 932x957  B 959,105 933x922  C 959,105 933x457  D 959,570 933x457",
    "bars at the bottom": "A 8,40 948x1032  B 964,40 948x1012  C 964,40 948x502  D 964,550 948x502",
    "tall bars": "A 8,40 948x1032  B 964,120 948x952  C 964,120 948x472  D 964,600 948x472",
    "no bars": "A 8,40 948x1032  B 964,40 948x1032  C 964,40 948x512  D 964,560 948x512",
  },
  "H[S[A H[B C]] D]": {
    default: "A 8,110 948x962  B 8,110 470x962  C 486,110 470x962  D 964,40 948x1032",
    "gap 0": "A 0,102 960x978  B 0,102 480x978  C 480,102 480x978  D 960,32 960x1048",
    "gap 32": "A 64,166 864x850  B 64,166 400x850  C 528,166 400x850  D 992,96 864x920",
    margins: "A 19,140 932x887  B 19,140 462x887  C 489,140 462x887  D 959,70 933x957",
    "bars at the bottom": "A 8,40 948x992  B 8,40 470x992  C 486,40 470x992  D 964,40 948x1032",
    "tall bars": "A 8,200 948x872  B 8,200 470x872  C 486,200 470x872  D 964,40 948x1032",
    "no bars": "A 8,40 948x1032  B 8,40 470x1032  C 486,40 470x1032  D 964,40 948x1032",
  },
  "H[A V[B T[C D] E]]": {
    default:
      "A 8,40 948x1032  B 964,40 948x340  C 964,423 948x303  D 964,423 948x303  E 964,734 948x338",
    "gap 0":
      "A 0,32 960x1048  B 960,32 960x350  C 960,417 960x314  D 960,417 960x314  E 960,731 960x349",
    "gap 32":
      "A 64,96 864x920  B 992,96 864x264  C 992,459 864x229  D 992,459 864x229  E 992,752 864x264",
    margins:
      "A 19,70 932x957  B 959,70 933x315  C 959,428 933x278  D 959,428 933x278  E 959,714 933x313",
    "bars at the bottom":
      "A 8,40 948x1032  B 964,40 948x340  C 964,388 948x318  D 964,388 948x318  E 964,734 948x338",
    "tall bars":
      "A 8,40 948x1032  B 964,40 948x340  C 964,468 948x258  D 964,468 948x258  E 964,734 948x338",
    "no bars":
      "A 8,40 948x1032  B 964,40 948x338  C 964,386 948x338  D 964,386 948x338  E 964,732 948x340",
  },
  "H[A T[B S[C D]]]": {
    default: "A 8,40 948x1032  B 964,75 948x997  C 964,145 948x927  D 964,145 948x927",
    "gap 0": "A 0,32 960x1048  B 960,67 960x1013  C 960,137 960x943  D 960,137 960x943",
    "gap 32": "A 64,96 864x920  B 992,131 864x885  C 992,201 864x815  D 992,201 864x815",
    margins: "A 19,70 932x957  B 959,105 933x922  C 959,175 933x852  D 959,175 933x852",
    "bars at the bottom": "A 8,40 948x1032  B 964,40 948x1012  C 964,40 948x972  D 964,40 948x972",
    "tall bars": "A 8,40 948x1032  B 964,120 948x952  C 964,280 948x792  D 964,280 948x792",
    "no bars": "A 8,40 948x1032  B 964,40 948x1032  C 964,40 948x1032  D 964,40 948x1032",
  },
};

const ROWS = {
  H: [
    "8 1904",
    "8 948  964 948",
    "8 629  645 629  1282 630",
    "8 470  486 470  964 470  1442 470",
    "8 374  390 374  772 374  1154 374  1536 376",
    "8 310  326 310  644 310  962 310  1280 310  1598 314",
  ],
  V: [
    "40 1032",
    "40 512  560 512",
    "40 338  386 338  732 340",
    "40 252  300 252  560 252  820 252",
    "40 200  248 200  456 200  664 200  872 200",
    "40 165  213 165  386 165  559 165  732 165  905 167",
  ],
};

// How a split shares out the pixels that do not divide evenly is not fixed: a split of n
// tiles has at most n - 1 of them, and nested ones add up.
const ROUNDING = 5;

describe("geometry", () => {
  let screen;
  const start = (settings) => (screen = new LayoutScreen(settings));
  afterEach(() => screen.cleanup());

  const check = (layout) => expect(screen.mismatch(layout)).toBeNull();

  const expectRecorded = (recorded) => {
    const frames = screen.frames();
    expect(Object.keys(frames).sort()).toEqual(Object.keys(recorded).sort());
    for (const [letter, [x, y, width, height]] of Object.entries(recorded)) {
      const [fx, fy, fw, fh] = frames[letter];
      const off = [fx - x, fy - y, fx + fw - x - width, fy + fh - y - height].map(Math.abs);
      expect(Math.max(...off), `${letter} at ${frames[letter]}`).toBeLessThanOrEqual(ROUNDING);
    }
  };

  const cases = Object.entries(LAYOUTS).flatMap(([layout, recorded]) =>
    Object.entries(recorded).map(([name, line]) => [layout, name, line])
  );
  it.each(cases)("%s with %s", (layout, name, line) => {
    start(SETTINGS[name]);
    screen.build(layout);
    expectRecorded(
      Object.fromEntries(
        [...line.matchAll(/(\w) (\d+),(\d+) (\d+)x(\d+)/g)].map(([, w, ...n]) => [w, n.map(Number)])
      )
    );
  });

  it.each(Object.entries(ROWS))("one to six windows (%s), and back to one", (kind, recorded) => {
    start();
    const checkRow = (names) => {
      check(`${kind}[${names.join(" ")}]`);
      const pairs = recorded[names.length - 1].split("  ").map((p) => p.split(" ").map(Number));
      expectRecorded(
        Object.fromEntries(
          names.map((w, i) => {
            const [at, size] = pairs[i];
            return [w, kind === "H" ? [at, 40, size, 1032] : [8, at, 1904, size]];
          })
        )
      );
    };
    let names = [];
    for (const letter of "ABCDEF") {
      screen.open(letter);
      if (names.length === 0 && kind === "V") screen.command(letter, "LayoutToggle");
      names.push(letter);
      checkRow(names);
    }
    for (const letter of "CAFDB") {
      screen.close(letter);
      names = names.filter((n) => n !== letter);
      checkRow(names);
    }
  });

  it("equal tiles differ by a pixel at most (forge-oq4z)", () => {
    start();
    for (const letter of "ABCDEF") screen.open(letter);
    const widths = Object.values(screen.frames()).map(([, , width]) => width);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  });

  it("a lone window without its gap fills the work area, inside the margins", () => {
    start({
      "window-gap-size": 16,
      "window-gap-hidden-on-single": true,
      "window-margin-left": 50,
    });
    const { x, y, width, height } = WORK_AREA;
    screen.open("A");
    expect(screen.frames().A).toEqual([x + 50, y, width - 50, height]);
    screen.open("B");
    check("H[A B]");
    screen.close("A");
    expect(screen.frames().B).toEqual([x + 50, y, width - 50, height]);
  });
});

describe("directions", () => {
  let screen;
  const start = (settings) => (screen = new LayoutScreen(settings));
  afterEach(() => screen.cleanup());

  const check = (layout) => expect(screen.mismatch(layout)).toBeNull();

  it("Split on a lone window turns the monitor, without a container", () => {
    start();
    screen.open("A");
    screen.split("A", "vertical");
    screen.open("B");
    check("V[A B]");
    screen.close("B");
    screen.split("A", "horizontal");
    screen.open("C");
    check("H[A C]");
  });

  it("the layout toggle turns the focused container only", () => {
    start();
    screen.build("H[A V[B H[C D]]]");
    screen.command("D", "LayoutToggle");
    check("H[A V[B V[C D]]]");
    screen.command("B", "LayoutToggle");
    check("H[A H[B V[C D]]]");
    screen.command("A", "LayoutToggle");
    check("V[A H[B V[C D]]]");
    for (const letter of "ABD") screen.command(letter, "LayoutToggle");
    check("H[A V[B H[C D]]]");
  });

  it("a second Split changes the direction chosen, in the same container", () => {
    start();
    screen.build("H[A B]");
    screen.split("B", "horizontal");
    screen.split("B", "vertical");
    screen.open("C");
    check("H[A V[B C]]");
    screen.split("C", "vertical");
    screen.command("C", "LayoutToggle");
    screen.open("D");
    check("H[A V[B H[C D]]]");
  });

  it.each(["T", "S"])("the layout toggle makes a group (%s) the split it was", (kind) => {
    start();
    screen.build(`H[A ${kind}[B C]]`);
    screen.command("B", "LayoutToggle");
    check("H[A H[B C]]");
  });

  it("Split does nothing in a group", () => {
    start();
    screen.build("H[A T[B C]]");
    screen.split("C", "vertical");
    screen.open("D");
    check("H[A T[B C D]]");
  });

  it.each([
    ["tabbed", "T"],
    ["stacked", "S"],
  ])("default-window-layout %s is for the container a Split makes", (layout, kind) => {
    start({ "default-window-layout": layout });
    screen.open("A");
    screen.open("B");
    check("H[A B]");
    screen.split("B", "vertical");
    check(`H[A ${kind}[B]]`);
    screen.open("C");
    check(`H[A ${kind}[B C]]`);
  });

  describe("quarter tiling (auto-split-enabled)", () => {
    it("splits the longer side of the focused window", () => {
      start({ "auto-split-enabled": true });
      for (const letter of "ABCDE") screen.open(letter);
      check("H[A V[B H[C V[D E]]]]");
    });

    it("gives way to a direction chosen with Split", () => {
      start({ "auto-split-enabled": true });
      screen.open("A");
      screen.split("A", "vertical");
      screen.open("B");
      check("V[A B]");
      screen.open("C"); // B is 1912 x 520: back to its shape
      check("V[A H[B C]]");
      screen.split("C", "horizontal"); // 956 x 520: its shape says the same
      screen.split("C", "vertical");
      screen.open("D");
      check("V[A H[B V[C D]]]");
    });

    it("turned off, the next window joins the focused container", () => {
      start({ "auto-split-enabled": true });
      for (const letter of "ABC") screen.open(letter);
      check("H[A V[B C]]");
      screen.ctx.settings.set_boolean("auto-split-enabled", false);
      screen.open("D");
      check("H[A V[B C D]]");
      screen.focus("A");
      screen.open("E");
      check("H[A E V[B C D]]");
    });
  });
});
