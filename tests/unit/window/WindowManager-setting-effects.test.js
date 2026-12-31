import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { SETTING_EFFECTS } from "../../../lib/extension/window.js";

const SCHEMA_ID = "org.gnome.shell.extensions.forge";
const SCHEMA_FILE = new URL(`../../../schemas/${SCHEMA_ID}.gschema.xml`, import.meta.url);

/** The key names of one <schema> in the gschema file. */
function schemaKeys(id) {
  const xml = readFileSync(SCHEMA_FILE, "utf8");
  const schema = xml.match(
    new RegExp(`<schema id="${id.replaceAll(".", "\\.")}"[^>]*>([\\s\\S]*?)</schema>`)
  )[1];
  return [...schema.matchAll(/<key[^>]*\bname="([^"]+)"/g)].map((m) => m[1]);
}

describe("SETTING_EFFECTS", () => {
  it("says what a change to each setting of the main schema does, and names no other key", () => {
    // A new key belongs in the table with its effect, or NOTHING and the reason
    // (forge-0v0i: a key the layout reads but nothing renders for stays stale).
    expect(Object.keys(SETTING_EFFECTS).sort()).toEqual(schemaKeys(SCHEMA_ID).sort());
  });
});
