import type { Preview } from "@storybook/html-vite";
import { themes } from "storybook/theming";
import "../src/tailwind.css";
import "../src/style.css";
import "solid-notifications/index.css";
import { disposeSolidStories } from "../src/stories/solidStory";
import { applyColorScheme } from "../src/ui/hooks";
import * as palette from "../src/ui/palette";

/**
 * Night-only pin (standing instruction): every story renders dark unless it
 * explicitly opts out via `parameters.colorScheme: "light"`. Uses the same
 * mechanism `UIProvider forceColorScheme` applies (`src/ui/theme.tsx`):
 * `applyColorScheme` sets the shared colour-scheme signal plus the
 * `data-color-scheme` attribute/style on <html>/<body>, so CSS-var and JS
 * token consumers agree. Running it in the decorator (before `storyFn`)
 * means Solid roots initialise dark; a story-local `<UIProvider
 * forceColorScheme=…>` can still override during its own render, as the
 * existing fixture Frames do.
 *
 * No global Palette-MVP toolbar: proposal families are previewed scoped
 * inside `PaletteMvp.stories.tsx` (its `ThemeScope` chips), so no toolbar
 * selection can recolour other stories off the live palette. The former
 * switch defaulted to "current" (live) — removing it makes that permanent.
 */
function pinColorScheme(context: {
  parameters?: { colorScheme?: unknown } | null;
}): void {
  const requested = context.parameters?.colorScheme;
  applyColorScheme(requested === "light" ? "light" : "dark");
}

const preview: Preview = {
  decorators: [
    (storyFn, context) => {
      pinColorScheme(context);
      return storyFn(context);
    },
  ],
  beforeEach: (context) => {
    pinColorScheme(context);
    // Docs renders every story in a group together; disposing here would blank
    // all but the last one. Story-mode navigation still gets a clean teardown.
    if (context.viewMode === "story") disposeSolidStories();
  },
  parameters: {
    docs: { theme: themes.dark },
    backgrounds: {
      default: "canvas",
      values: [
        { name: "canvas", value: palette.BG_COLOR },
        { name: "panel", value: palette.SURFACE },
      ],
    },
    layout: "fullscreen",
    controls: { expanded: true },
    viewport: {
      options: {
        desktop1600: {
          name: "Desktop 1600×1000",
          styles: { width: "1600px", height: "1000px" },
          type: "desktop",
        },
      },
      defaultViewport: "desktop1600",
    },
  },
};

export default preview;
