import { describe, it, expect } from "vitest";
import St from "gi://St";

/**
 * Clutter's get_children() returns a new list, so removing children while
 * iterating it visits every child. The mock must too, or a clear-the-strip loop
 * passes here while skipping actors in the shell.
 */
describe("St container get_children", () => {
  it.each([
    ["BoxLayout", () => new St.BoxLayout()],
    ["Bin", () => new St.Bin()],
  ])("%s returns a copy, so remove-while-iterating visits every child", (_name, make) => {
    const box = make();
    const kids = [{}, {}, {}, {}];
    kids.forEach((kid) => box.add_child(kid));

    const visited = [];
    box.get_children().forEach((kid) => {
      visited.push(kid);
      box.remove_child(kid);
    });

    expect(visited).toEqual(kids);
    expect(box.get_children()).toEqual([]);
  });
});
