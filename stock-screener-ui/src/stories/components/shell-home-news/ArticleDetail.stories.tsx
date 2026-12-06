import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack } from "@/ui";
import { ArticleDetail } from "@/components/news/ArticleDetail";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import { ARTICLE_CONTENT, ARTICLE_FAILED_CONTENT, ARTICLE_ITEM, noop } from "./fixtures";

const meta: Meta = {
  title: "ShellHomeNews/News/ArticleDetail",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The reading pane from ArticleDetail.tsx, driven entirely by props: selected article, " +
          "analysed content, loading/error flags and callbacks. It composes the real SentimentBadge, " +
          "ImpactScore and TradeIdeaCard surfaces. The full-article toggle in the loaded story is a " +
          "story-local signal wired to the component's own onToggleFullContent; symbol and close " +
          "callbacks are no-ops here (navigation and fetching live in NewsPanel and are covered by " +
          "ArticleDetail.test.tsx). The failed-analysis specimen proves the summary stays hidden " +
          "while analysis_status is 'failed'.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const FRAME = {
  width: "720px",
  "max-width": "100%",
  height: "640px",
  display: "flex",
  "flex-direction": "column",
  border: "1px solid var(--color-fin-border)",
  "background-color": "var(--color-fin-surface)",
} as const;

const baseProps = {
  onClose: noop,
  onToggleFullContent: noop,
  onSymbolClick: noop,
};

export const EmptyAndLoading: Story = {
  name: "ArticleDetail — empty prompt and loading",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="ArticleDetail · empty / loading"
          detail="Nothing selected versus the analysis skeleton"
          meta="Select a headline"
          testId="story-article-detail-empty-frame"
        >
          <Stack gap="md">
            <Specimen label="Empty" detail="One terse prompt; no article chrome is reserved.">
              <Box style={{ ...FRAME, height: "240px" } as const}>
                <ArticleDetail
                  {...baseProps}
                  selectedArticle={null}
                  articleContent={null}
                  articleLoading={false}
                  isMobile={false}
                  showFullContent={false}
                />
              </Box>
            </Specimen>
            <Specimen label="Loading" detail="Header stays while the body skeletons load.">
              <Box style={{ ...FRAME, height: "360px" } as const}>
                <ArticleDetail
                  {...baseProps}
                  selectedArticle={ARTICLE_ITEM}
                  articleContent={null}
                  articleLoading
                  isMobile={false}
                  showFullContent={false}
                />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const LoadedWithSummary: Story = {
  name: "ArticleDetail — summary, takeaways, symbols and trade ideas",
  render: () =>
    solidStory(() => {
      const [showFull, setShowFull] = createSignal(false);
      return (
        <DemoStack>
          <DemoPanel
            title="ArticleDetail · loaded"
            detail="LLM summary with numbered takeaways; the full text sits behind the toggle"
            meta="View full article"
            testId="story-article-detail-loaded-frame"
          >
            <Specimen label="Analysed article" detail="Click View full article to expand the body; symbol badges are inert here.">
              <Box style={FRAME}>
                <ArticleDetail
                  selectedArticle={ARTICLE_ITEM}
                  articleContent={ARTICLE_CONTENT}
                  articleLoading={false}
                  isMobile={false}
                  showFullContent={showFull()}
                  onClose={noop}
                  onToggleFullContent={() => setShowFull((v) => !v)}
                  onSymbolClick={noop}
                />
              </Box>
            </Specimen>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const FailedAnalysisAndError: Story = {
  name: "ArticleDetail — failed analysis and fetch error",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="ArticleDetail · failed / error"
          detail="Unavailable analysis keeps the raw body; a fetch error adds the retry footer"
          meta="ANALYSIS UNAVAILABLE"
          testId="story-article-detail-failed-frame"
        >
          <Stack gap="md">
            <Specimen label="Analysis failed" detail="Warning alert, no summary or takeaways, body shown in full.">
              <Box style={{ ...FRAME, height: "420px" } as const}>
                <ArticleDetail
                  {...baseProps}
                  selectedArticle={ARTICLE_ITEM}
                  articleContent={ARTICLE_FAILED_CONTENT}
                  articleLoading={false}
                  isMobile={false}
                  showFullContent={false}
                />
              </Box>
            </Specimen>
            <Specimen label="Fetch error" detail="Error alert in the body and a Retry button in the footer.">
              <Box style={{ ...FRAME, height: "320px" } as const}>
                <ArticleDetail
                  {...baseProps}
                  selectedArticle={ARTICLE_ITEM}
                  articleContent={null}
                  articleLoading={false}
                  articleError="Article fetch failed"
                  isMobile={false}
                  showFullContent={false}
                  onRetryArticle={noop}
                />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const MobileCloseButton: Story = {
  name: "ArticleDetail — mobile close affordance",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="ArticleDetail · mobile"
          detail="The close button only exists in the mobile presentation"
          meta="isMobile"
          testId="story-article-detail-mobile-frame"
        >
          <Specimen label="Mobile header" detail="Close sits beside the headline; the desktop story above has none.">
            <Box style={{ ...FRAME, width: "390px", height: "480px" } as const}>
              <ArticleDetail
                {...baseProps}
                selectedArticle={ARTICLE_ITEM}
                articleContent={ARTICLE_CONTENT}
                articleLoading={false}
                isMobile
                showFullContent={false}
              />
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};
