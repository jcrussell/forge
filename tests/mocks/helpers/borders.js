/**
 * Give a window the border actors `focus` and `split` (test doubles), as tracking
 * the window and showing its split hint do.
 */
export function setBorders(wm, metaWindow, focus, split = null) {
  wm.decorationManager._borders.set(metaWindow.get_compositor_private(), { focus, split });
}
