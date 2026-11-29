// Gnome imports
import Adw from "gi://Adw";
import GObject from "gi://GObject";
import Gdk from "gi://Gdk";

// Extension imports
import { gettext as _ } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";

// Shared state
import { ConfigManager } from "../shared/settings.js";
import { PrefsThemeManager } from "./prefs-theme-manager.js";

// Prefs UI
import {
  ColorRow,
  DropDownRow,
  PreferencesPage,
  ResetButton,
  SpinButtonRow,
  SwitchRow,
} from "./widgets.js";
import { Logger } from "../shared/logger.js";

export class AppearancePage extends PreferencesPage {
  static {
    GObject.registerClass(this);
  }

  /**
   * @param {string} selector
   */
  static getCssSelectorAsMessage(selector) {
    switch (selector) {
      // Note: Preview hint currently shares tiled window color.
      case ".window-tiled-border":
        return _("Tiled window");
      case ".window-tabbed-border":
        return _("Tabbed window");
      case ".window-stacked-border":
        return _("Stacked window");
      case ".window-floated-border":
        return _("Floating window");
      case ".window-split-border":
        return _("Split direction hint");
    }
  }

  constructor({ settings, dir }) {
    super({ title: _("Appearance"), icon_name: "brush-symbolic" });
    this.settings = settings;
    let configMgr = new ConfigManager({ dir });
    this.themeMgr = new PrefsThemeManager({ configMgr: configMgr, settings: settings });
    this._addUnparseableStylesheetWarning();
    this.add_group({
      title: _("Gaps"),
      description: _("Change the gap size between windows"),
      children: [
        new SpinButtonRow({
          title: _("Gap size"),
          range: [0, 32, 1],
          settings,
          bind: "window-gap-size",
        }),
        new SpinButtonRow({
          title: _("Gap size multiplier"),
          range: [0, 32, 1],
          settings,
          bind: "window-gap-size-increment",
        }),
        new SwitchRow({
          title: _("Disable gaps for single window"),
          subtitle: _("Disables window gaps when only a single window is present"),
          settings,
          bind: "window-gap-hidden-on-single",
        }),
        new SwitchRow({
          title: _("Maximize single window"),
          subtitle: _("Automatically maximize when only one window is present"),
          settings,
          bind: "window-maximize-on-single",
        }),
      ],
    });
    this.add_group({
      title: _("Screen Edge Margins"),
      description: _("Add extra space at screen edges (useful for auto-hide panels/docks)"),
      children: [
        new SpinButtonRow({
          title: _("Top margin"),
          subtitle: _("Extra space at top of screen (pixels)"),
          range: [0, 100, 1],
          settings,
          bind: "window-margin-top",
        }),
        new SpinButtonRow({
          title: _("Bottom margin"),
          subtitle: _("Extra space at bottom of screen (pixels)"),
          range: [0, 100, 1],
          settings,
          bind: "window-margin-bottom",
        }),
        new SpinButtonRow({
          title: _("Left margin"),
          subtitle: _("Extra space at left of screen (pixels)"),
          range: [0, 100, 1],
          settings,
          bind: "window-margin-left",
        }),
        new SpinButtonRow({
          title: _("Right margin"),
          subtitle: _("Extra space at right of screen (pixels)"),
          range: [0, 100, 1],
          settings,
          bind: "window-margin-right",
        }),
      ],
    });
    this.add_group({
      title: _("Style"),
      description: _("Change how the shell looks"),
      children: [
        new SwitchRow({
          title: _("Preview hint"),
          subtitle: _("Shows where the window will be tiled when you let go of it"),
          settings,
          bind: "preview-hint-enabled",
        }),
        new SwitchRow({
          title: _("Border around focused window"),
          subtitle: _("Display a colored border around the focused window"),
          settings,
          bind: "focus-border-toggle",
        }),
        new SwitchRow({
          title: _("Disable focus border when single"),
          subtitle: _("Hides focus border when only a single window is present"),
          settings,
          bind: "focus-border-hidden-on-single",
        }),
        new SwitchRow({
          title: _("Window split hint border"),
          subtitle: _("Show split direction border on focused window"),
          settings,
          bind: "split-border-toggle",
        }),
        new SpinButtonRow({
          title: _("Border radius"),
          subtitle: _("Corner radius of the focus borders (0 for square corners)"),
          range: [0, 30, 1],
          settings,
          bind: "focus-border-radius",
          onChange: (value) => this._updateBorderRadius(value),
        }),
        new SpinButtonRow({
          title: _("Tab margin"),
          subtitle: _("Spacing between tabs in tabbed tiling mode (pixels)"),
          range: [0, 10, 1],
          settings,
          bind: "tabbed-tab-margin",
          onChange: (value) => this._updateTabMargin(value),
        }),
        new SpinButtonRow({
          title: _("Tab bar height"),
          subtitle: _("Height of each stacked/tabbed title bar (pixels)"),
          range: [1, 200, 1],
          settings,
          bind: "stacked-tab-bar-height",
        }),
        new DropDownRow({
          title: _("Tab bar position"),
          subtitle: _("Place the stacked/tabbed title bar at the top or bottom"),
          settings,
          bind: "tab-position",
          type: "s",
          items: [
            { id: "top", name: _("Top") },
            { id: "bottom", name: _("Bottom") },
          ],
        }),
        new SwitchRow({
          title: _("Forge in quick settings"),
          subtitle: _("Toggles the Forge tile in quick settings"),
          settings,
          bind: "quick-settings-enabled",
        }),
        new SwitchRow({
          title: _("Show tray icon"),
          subtitle: _("Show Forge icon in the top bar (separate from quick settings menu)"),
          settings,
          bind: "tray-icon-enabled",
        }),
      ],
    });
    this.add_group({
      title: _("Color"),
      description: _("Changes the focused window's border and preview hint colors"),
      children: [
        "window-tiled-border",
        "window-tabbed-border",
        "window-stacked-border",
        "window-floated-border",
        "window-split-border",
      ].map((x) => this._createColorOptionWidget(x)),
    });
  }

  /**
   * forge-y3jy: the theme manager refuses to overwrite an overrides.css that did
   * not parse cleanly, because the round-trip would delete everything after the
   * error. That refusal has to be visible — every control on this page would
   * otherwise appear to work while nothing persisted, and Logger output is
   * compiled out in production builds.
   */
  _addUnparseableStylesheetWarning() {
    const parsingErrors = this.themeMgr.overridesAst?.stylesheet?.parsingErrors ?? [];
    if (parsingErrors.length === 0) return;

    this.add_group({
      title: _("Stylesheet cannot be parsed"),
      description: _(
        "Colors and border sizes cannot be saved until the errors in ~/.config/forge/stylesheet/forge/overrides.css are fixed. Delete that file to start again from the default stylesheet."
      ),
      children: [],
    });
  }

  /**
   * @param {string} prefix
   */
  _createColorOptionWidget(prefix) {
    const selector = `.${prefix}`;
    const theme = this.themeMgr;
    const title = AppearancePage.getCssSelectorAsMessage(selector);
    const colorScheme = theme.getColorSchemeBySelector(selector);
    const row = new Adw.ExpanderRow({ title });

    const borderSizeRow = new SpinButtonRow({
      title: _("Border size"),
      range: [1, 6, 1],
      max_width_chars: 1,
      max_length: 1,
      width_chars: 2,
      xalign: 1,
      init: theme.removePx(theme.getCssProperty(selector, "border-width").value),
      onChange: (value) => {
        const px = theme.addPx(value);
        Logger.debug(`Setting border width for selector: ${selector} ${px}`);
        theme.setCssProperty(selector, "border-width", px);
      },
    });

    borderSizeRow.add_suffix(
      new ResetButton({
        onReset: () => {
          theme.removeCssOverride(selector, "border-width");
          // The spin's change handler then finds the value already in effect.
          borderSizeRow.activatable_widget.value = Number(
            theme.removePx(theme.getCssProperty(selector, "border-width").value)
          );
        },
      })
    );

    // Every property a colour change sets; Reset removes them all.
    const colorProperties = [
      [selector, "border-color"],
      ...(colorScheme === "tabbed"
        ? [
            [`.window-${colorScheme}-tab`, "border-color"],
            [`.window-${colorScheme}-tab-active`, "background-color"],
          ]
        : []),
      [`.window-tilepreview-${colorScheme}`, "border-color"],
      [`.window-tilepreview-${colorScheme}`, "background-color"],
    ];

    const updateCssColors = (rgbaString) => {
      // Gdk.RGBA.parse throws on a non-string (forge-el84).
      if (typeof rgbaString !== "string") return;
      const rgba = new Gdk.RGBA();

      if (rgba.parse(rgbaString)) {
        Logger.debug(`Setting color for selector: ${selector} ${rgbaString}`);
        const previewBorderRgba = rgba.copy();
        const previewBackgroundRgba = rgba.copy();
        const overviewBackgroundRgba = rgba.copy();

        previewBorderRgba.alpha = 0.3;
        previewBackgroundRgba.alpha = 0.2;
        overviewBackgroundRgba.alpha = 0.5;

        // The primary color updates the focus hint:
        theme.setCssProperty(selector, "border-color", rgba.to_string());

        // Only apply below on the tabbed scheme
        if (colorScheme === "tabbed") {
          const tabBorderRgba = rgba.copy();
          const tabActiveBackgroundRgba = rgba.copy();
          tabBorderRgba.alpha = 0.6;
          theme.setCssProperty(
            `.window-${colorScheme}-tab`,
            "border-color",
            tabBorderRgba.to_string()
          );
          theme.setCssProperty(
            `.window-${colorScheme}-tab-active`,
            "background-color",
            tabActiveBackgroundRgba.to_string()
          );
        }
        // And then finally the preview when doing drag/drop tiling:
        theme.setCssProperty(
          `.window-tilepreview-${colorScheme}`,
          "border-color",
          previewBorderRgba.to_string()
        );
        theme.setCssProperty(
          `.window-tilepreview-${colorScheme}`,
          "background-color",
          previewBackgroundRgba.to_string()
        );
      }
    };

    const borderColorRow = new ColorRow({
      title: _("Border color"),
      init: theme.getCssProperty(selector, "border-color").value,
      onChange: updateCssColors,
    });

    borderColorRow.add_suffix(
      new ResetButton({
        onReset: () => {
          // Remove the overrides rather than writing the defaults back, so a later
          // release's colours still reach this user.
          for (const [sel, property] of colorProperties) theme.removeCssOverride(sel, property);
          const color = theme.getCssProperty(selector, "border-color").value;
          // forge-ijl3: Gdk.RGBA.parse(undefined) throws out of the click handler.
          if (typeof color !== "string") return;
          const rgba = new Gdk.RGBA();
          if (rgba.parse(color)) {
            borderColorRow.colorButton.set_rgba(rgba);
          }
        },
      })
    );

    row.add_row(borderColorRow);
    row.add_row(borderSizeRow);

    return row;
  }

  /**
   * Update border-radius CSS property for all relevant selectors
   * @param {number} value - The border radius in pixels
   */
  _updateBorderRadius(value) {
    const theme = this.themeMgr;
    const px = theme.addPx(value);

    const borderSelectors = [
      ".window-tiled-border",
      ".window-split-border",
      ".window-stacked-border",
      ".window-tabbed-border",
      ".window-floated-border",
    ];

    const previewSelectors = [
      ".window-tilepreview-tiled",
      ".window-tilepreview-stacked",
      ".window-tilepreview-swap",
      ".window-tilepreview-tabbed",
    ];

    for (const selector of [...borderSelectors, ...previewSelectors]) {
      theme.setCssProperty(selector, "border-radius", px);
    }

    Logger.debug(`Setting border-radius to ${px} for all border selectors`);
  }

  /**
   * Update tab margin CSS property
   * @param {number} value - The tab margin in pixels
   */
  _updateTabMargin(value) {
    const theme = this.themeMgr;
    const px = theme.addPx(value);
    theme.setCssProperty(".window-tabbed-tab", "margin", px);
    Logger.debug(`Setting tab margin to ${px}`);
  }
}
