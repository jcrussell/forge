import { describe, it, expect } from "vitest";
import St from "gi://St";
import { FINALIZED_ACTOR_ERROR } from "../../mocks/helpers/finalizeActor.js";
import { createMockWindowGroup } from "../../mocks/helpers/globalSetup.js";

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

/**
 * A tab or strip Forge touches after its destroy logs "has been already
 * disposed" in the shell; the mock throws, so a test that reaches one fails.
 */
describe("a destroyed St actor", () => {
  function strip() {
    const group = createMockWindowGroup();
    const box = new St.BoxLayout();
    const tab = new St.BoxLayout();
    const button = new St.Button({ label: "title" });
    group.add_child(box);
    box.add_child(tab);
    tab.add_child(button);
    return { group, box, tab, button };
  }

  it.each([
    ["get_parent", (tab) => tab.get_parent()],
    ["get_child_at_index", (tab) => tab.get_child_at_index(0)],
    ["get_children", (tab) => tab.get_children()],
    ["contains", (tab) => tab.contains({})],
    ["add_child", (tab) => tab.add_child(new St.Bin())],
    ["hide", (tab) => tab.hide()],
    ["set_position", (tab) => tab.set_position(0, 0)],
    ["add_style_class_name", (tab) => tab.add_style_class_name("x")],
    ["connect", (tab) => tab.connect("destroy", () => {})],
    ["a second destroy", (tab) => tab.destroy()],
  ])("throws on %s", (_name, use) => {
    const { tab } = strip();
    tab.destroy();
    expect(() => use(tab)).toThrow(FINALIZED_ACTOR_ERROR);
  });

  it("takes its children with it and leaves its parent", () => {
    const { group, box, tab, button } = strip();
    const destroyed = [];
    tab.connect("destroy", () => destroyed.push(tab.get_parent()));
    box.destroy();
    expect(group.get_children()).toEqual([]);
    expect(destroyed).toEqual([box]);
    expect(() => tab.get_parent()).toThrow(FINALIZED_ACTOR_ERROR);
    expect(() => button.hide()).toThrow("St.Button has been already deallocated");
  });

  it("destroy_all_children finalizes every child and not the container", () => {
    const { box, tab } = strip();
    box.destroy_all_children();
    expect(box.get_children()).toEqual([]);
    expect(() => tab.hide()).toThrow(FINALIZED_ACTOR_ERROR);
  });
});

describe("an St actor with a parent", () => {
  it("is refused by a second container until it leaves the first", () => {
    const [first, second, tab] = [new St.BoxLayout(), new St.BoxLayout(), new St.BoxLayout()];
    first.add_child(tab);
    expect(tab.get_parent()).toBe(first);
    expect(() => second.add_child(tab)).toThrow("child->priv->parent == NULL");
    expect(() => createMockWindowGroup().add_child(tab)).toThrow("child->priv->parent == NULL");
    first.remove_child(tab);
    second.add_child(tab);
    expect(tab.get_parent()).toBe(second);
  });
});
