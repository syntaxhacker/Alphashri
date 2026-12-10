import type { Preview } from "@storybook/html-vite";
import { themes } from "storybook/theming";
import "../src/tailwind.css";
import "../src/style.css";
import "solid-notifications/index.css";
import { disposeSolidStories } from "../src/stories/solidStory";
import { MVP_PALETTES, mvpPaletteCssVars } from "../src/ui/palette";
import * as palette from "../src/ui/palette";

const PALETTE_STYLE_ID = "palette-mvp-global";

/**
 * Palette MVP switch (Storybook-only proposal): injects the selected
 * family's full CSS-variable map at :root[data-palette-mvp] so every story
 * recolours, not just the MVP specimen. "Current" removes the layer and
 * restores the live palette byte-for-byte. App code never reads this.
 */
function applyGlobalPalette(id: string): void {
  const existing = document.getElementById(PALETTE_STYLE_ID);
  const def = MVP_PALETTES.find((p) => p.id === id);
  if (!def) {
    existing?.remove();
    document.documentElement.removeAttribute("data-palette-mvp");
    return;
  }
  const css = `:root[data-palette-mvp]{${Object.entries(mvpPaletteCssVars(def))
    .map(([name, value]) => `${name}:${value};`)
    .join("")}}`;
  let style = existing as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = PALETTE_STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = css;
  document.documentElement.setAttribute("data-palette-mvp", def.id);
}

const preview: Preview = {
  globalTypes: {
    palette: {
      name: "Palette MVP",
      description: "Proposal palette families (Storybook only)",
      defaultValue: "current",
      toolbar: {
        icon: "paintbrush",
        title: "Palette MVP",
        dynamicTitle: true,
        items: [
          { value: "current", title: "Current (live)" },
          ...MVP_PALETTES.map((p) => ({ value: p.id, title: p.label })),
        ],
      },
    },
  },
  beforeEach: (context) => {
    const paletteId = (context.globals as { palette?: string } | undefined)?.palette ?? "current";
    applyGlobalPalette(paletteId);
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
  },
};

export default preview;
