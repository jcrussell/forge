/**
 * The GSettings user-value API (get_user_value, get_default_value, reset) for an
 * ad-hoc settings mock. `read(key)` returns the stored value or undefined when the
 * key is at its default; `remove(key)` forgets it; `defaults` are the schema
 * defaults (undefined when not given).
 * @param {{ read: (key: string) => any, remove: (key: string) => void, defaults?: object }} opts
 */
export function userValueApi({ read, remove, defaults = {} }) {
  const variant = (value) => ({
    recursiveUnpack: () => value,
    equal: (other) => JSON.stringify(other.recursiveUnpack()) === JSON.stringify(value),
  });
  return {
    get_user_value: (key) => (read(key) === undefined ? null : variant(read(key))),
    get_default_value: (key) => variant(defaults[key]),
    reset: (key) => remove(key),
  };
}
