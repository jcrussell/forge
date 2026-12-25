/** Where tests read a tree's title bar actors. */

/** The tab of `node`, or null. */
export function tabOf(tree, node) {
  return tree.titleBars.tabOf(node);
}

/** The title bar strip of container `con`, or null. */
export function stripOf(tree, con) {
  return tree.titleBars.stripOf(con);
}
