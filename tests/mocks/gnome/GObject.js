// Mock GObject namespace
import { withSignals, registerSignals } from "../helpers/signalMixin.js";

export const SignalFlags = {
  RUN_FIRST: 1 << 0,
  RUN_LAST: 1 << 1,
  RUN_CLEANUP: 1 << 2,
  NO_RECURSE: 1 << 3,
  DETAILED: 1 << 4,
  ACTION: 1 << 5,
  NO_HOOKS: 1 << 6,
};

// The base of a GObject subclass written in JS: it has the signals it was
// registered with, its parents', and notify
class GObjectBase extends withSignals(class {}, { kind: "GObject.Object" }) {}

export { GObjectBase as Object };

// Mock for GObject.registerClass
export function registerClass(...args) {
  // In real GObject, this would register the class with the type system.
  // For testing, the class is returned unchanged (the last argument, after the
  // optional metadata) and its Signals are recorded: connecting or emitting a
  // signal the class does not have throws, as in GJS.
  const klass = args[args.length - 1];
  if (args.length > 1 && args[0].Signals) registerSignals(klass, Object.keys(args[0].Signals));
  return klass;
}

export default {
  SignalFlags,
  Object: GObjectBase,
  registerClass,
};
