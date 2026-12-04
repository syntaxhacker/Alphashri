import { createElement, Fragment } from "react";
import { Description, Title } from "@storybook/addon-docs/blocks";

/**
 * Autodocs renders <Primary/> by default. On a family page with one story that
 * repeats the whole landing page under a Docs tab. Keep the autodocs entry and
 * its prose, but render documentation instead of a second copy of the story.
 */
export const overviewDocsPage = (storyId: string) => () =>
  createElement(
    Fragment,
    null,
    createElement(Title),
    createElement(Description, { of: "meta" }),
    createElement(
      "p",
      null,
      "Full page: ",
      createElement(
        "a",
        { href: `../?path=/story/${storyId}`, target: "_top" },
        "Open the overview story",
      ),
    ),
  );
