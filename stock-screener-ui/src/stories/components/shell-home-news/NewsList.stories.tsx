import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack } from "@/ui";
import { NewsList } from "@/components/news/NewsList";
import {
  ArticleView,
  NewsFilterControls,
  NewsItemCard,
  NewsListContent,
  NewsListHeader,
  NewsSourceGroup,
} from "@/components/news/NewsHelpers";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import {
  ARTICLE_CONTENT,
  BLOOMBERG_ITEM,
  GROUPED_NEWS,
  MONEYCONTROL_ITEM,
  NEWS_ITEMS,
  REUTERS_ITEM_1,
  SOURCE_DATA,
  SOURCE_NAMES,
  noop,
} from "./fixtures";

const meta: Meta = {
  title: "ShellHomeNews/News/NewsList",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The prop-driven news surfaces from NewsList.tsx and NewsHelpers.tsx: the desk feed " +
          "(toolbar, story count, source selector, grouped desk-variant rows with sentiment and " +
          "impact meta), the grouped list content with unread dots and collapsible source groups, " +
          "the filter controls and panel header, and the standalone ArticleView. Every callback " +
          "in these stories is a no-op or a story-local signal — fetching, WebSocket updates and " +
          "localStorage read-tracking live in NewsPanel (out of this lane) and are covered by " +
          "NewsList.test.tsx / NewsHelpers.test.tsx. Headline stamps use relative offsets, so " +
          "formatTimeAgo reads the same in every session.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const FEED_FRAME = {
  width: "640px",
  "max-width": "100%",
  height: "560px",
  display: "flex",
  "flex-direction": "column",
  border: "1px solid var(--color-fin-border)",
  "background-color": "var(--color-fin-surface)",
} as const;

const ARTICLE_FRAME = {
  width: "640px",
  "max-width": "100%",
  height: "460px",
  display: "flex",
  "flex-direction": "column",
  border: "1px solid var(--color-fin-border)",
  "background-color": "var(--color-fin-surface)",
} as const;

export const NewsListLoaded: Story = {
  name: "NewsList — loaded desk feed",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="NewsList · loaded"
          detail="Desk-variant rows grouped by source; the selected article is marked"
          meta="Reuters / Bloomberg / Moneycontrol"
          testId="story-news-list-loaded-frame"
        >
          <Specimen label="Market feed" detail="Sentiment badge and compact impact score ride on rows that carry them.">
            <Box style={FEED_FRAME}>
              <NewsList
                loading={false}
                error={null}
                selectedSource="all"
                sourceData={SOURCE_DATA}
                selectedArticle={REUTERS_ITEM_1}
                onSourceChange={noop}
                onRefresh={noop}
                onArticleClick={noop}
                groupedNewsItems={GROUPED_NEWS}
                sourceNames={SOURCE_NAMES}
                expandedSources={new Set(SOURCE_NAMES)}
                toggleSourceExpanded={noop}
              />
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const NewsListStates: Story = {
  name: "NewsList — loading, empty and error",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="NewsList · states"
          detail="Initial loader only before the first payload; empty and error keep the toolbar"
          meta="loading / empty / error"
          testId="story-news-list-states-frame"
        >
          <Stack gap="md">
            <Specimen label="Loading" detail="Skeleton rows while grouped items are still empty.">
              <Box style={{ ...FEED_FRAME, height: "300px" } as const}>
                <NewsList
                  loading
                  error={null}
                  selectedSource="all"
                  sourceData={SOURCE_DATA}
                  selectedArticle={null}
                  onSourceChange={noop}
                  onRefresh={noop}
                  onArticleClick={noop}
                  groupedNewsItems={{}}
                  sourceNames={[]}
                  expandedSources={new Set()}
                  toggleSourceExpanded={noop}
                />
              </Box>
            </Specimen>
            <Specimen label="Empty" detail="No stories across no sources.">
              <Box style={{ ...FEED_FRAME, height: "220px" } as const}>
                <NewsList
                  loading={false}
                  error={null}
                  selectedSource="all"
                  sourceData={SOURCE_DATA}
                  selectedArticle={null}
                  onSourceChange={noop}
                  onRefresh={noop}
                  onArticleClick={noop}
                  groupedNewsItems={{}}
                  sourceNames={[]}
                  expandedSources={new Set()}
                  toggleSourceExpanded={noop}
                />
              </Box>
            </Specimen>
            <Specimen label="Error" detail="The fetch error surfaces inline under the toolbar.">
              <Box style={{ ...FEED_FRAME, height: "220px" } as const}>
                <NewsList
                  loading={false}
                  error="Failed to load news"
                  selectedSource="all"
                  sourceData={SOURCE_DATA}
                  selectedArticle={null}
                  onSourceChange={noop}
                  onRefresh={noop}
                  onArticleClick={noop}
                  groupedNewsItems={{}}
                  sourceNames={[]}
                  expandedSources={new Set()}
                  toggleSourceExpanded={noop}
                />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const HelpersGroupedContent: Story = {
  name: "NewsHelpers — grouped content, cards and source groups",
  render: () =>
    solidStory(() => {
      const [expanded, setExpanded] = createSignal<Set<string>>(new Set(["Reuters"]));
      const toggle = (source: string) =>
        setExpanded((prev) => {
          const next = new Set(prev);
          if (next.has(source)) next.delete(source);
          else next.add(source);
          return next;
        });
      return (
        <DemoStack>
          <DemoPanel
            title="NewsHelpers · grouped content"
            detail="Default-variant grouping with unread dots; click a source header to toggle it"
            meta="NewsListContent / NewsSourceGroup / NewsItemCard"
            testId="story-news-helpers-frame"
          >
            <Stack gap="md">
              <Specimen label="Grouped list" detail="Reuters is read, so its rows carry no dot; Bloomberg starts collapsed.">
                <Box style={{ width: "560px", "max-width": "100%" }}>
                  <NewsListContent
                    loading={false}
                    error={null}
                    newsItems={NEWS_ITEMS}
                    selectedSource="all"
                    sourceNames={SOURCE_NAMES}
                    groupedNewsItems={GROUPED_NEWS}
                    expandedSources={expanded()}
                    readIds={new Set(["story-reliance-results", "story-rbi-rates"])}
                    onToggleSource={toggle}
                    onArticleClick={noop}
                  />
                </Box>
              </Specimen>
              <Specimen label="Standalone cards" detail="Desk variant clamps to two lines and marks the selected row; default variant keeps the unread dot.">
                <Stack gap="sm">
                  <Box style={{ width: "560px", "max-width": "100%", border: "1px solid var(--color-fin-border)" }}>
                    <NewsItemCard item={REUTERS_ITEM_1} isUnread selected variant="desk" onClick={noop} />
                    <NewsItemCard item={BLOOMBERG_ITEM} isUnread={false} variant="desk" onClick={noop} />
                  </Box>
                  <Box style={{ width: "560px", "max-width": "100%" }}>
                    <NewsItemCard item={REUTERS_ITEM_1} isUnread onClick={noop} />
                  </Box>
                </Stack>
              </Specimen>
              <Specimen label="Collapsed source group" detail="The group header stays put and counts its articles.">
                <Box style={{ width: "560px", "max-width": "100%" }}>
                  <NewsSourceGroup
                    source="Moneycontrol"
                    items={[MONEYCONTROL_ITEM]}
                    isExpanded={false}
                    readIds={new Set()}
                    onToggle={noop}
                    onItemClick={noop}
                  />
                </Box>
              </Specimen>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const FilterControlsAndHeader: Story = {
  name: "NewsHelpers — filter controls and panel header",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="NewsHelpers · chrome"
          detail="Source selector, auto-refresh interval, unread badge and the panel header"
          meta="ws live / refreshing"
          testId="story-news-chrome-frame"
        >
          <Stack gap="md">
            <Specimen label="Filter controls" detail="The unread badge is a mark-all-read button; refresh disables while loading.">
              <Box style={{ width: "520px", "max-width": "100%" }}>
                <NewsFilterControls
                  sourceData={SOURCE_DATA}
                  selectedSource="all"
                  autoRefreshMs="0"
                  loading={false}
                  isRefreshing={false}
                  unreadCount={3}
                  onSourceChange={noop}
                  onRefresh={noop}
                  onAutoRefreshChange={noop}
                  onMarkAllRead={noop}
                />
              </Box>
            </Specimen>
            <Specimen label="Header · live and refreshing" detail="Green dot for the WebSocket state plus the refreshing loader.">
              <Box style={{ width: "520px", "max-width": "100%" }}>
                <NewsListHeader wsConnected isRefreshing onClose={noop} />
              </Box>
            </Specimen>
            <Specimen label="Header · quiet" detail="No dot and no loader when disconnected and idle.">
              <Box style={{ width: "520px", "max-width": "100%" }}>
                <NewsListHeader wsConnected={false} isRefreshing={false} onClose={noop} />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ArticleViewLoaded: Story = {
  name: "ArticleView — loaded body with symbols",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="ArticleView · loaded"
          detail="Headline, meta, symbol badges and paragraph body"
          meta="Open Original link"
          testId="story-article-view-loaded-frame"
        >
          <Specimen label="Article" detail="Symbol badges are buttons; the instrument-backed one carries the chart icon.">
            <Box style={ARTICLE_FRAME}>
              <ArticleView
                article={ARTICLE_CONTENT}
                content={ARTICLE_CONTENT}
                loading={false}
                error={null}
                onBack={noop}
                onClose={noop}
                onSymbolClick={noop}
              />
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ArticleViewLoadingAndError: Story = {
  name: "ArticleView — loading and error with retry",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="ArticleView · loading / error"
          detail="The body swaps between loader, error alert with retry, and the fallback line"
          meta="retry"
          testId="story-article-view-states-frame"
        >
          <Stack gap="md">
            <Specimen label="Loading" detail="Loader while the article body is on its way.">
              <Box style={{ ...ARTICLE_FRAME, height: "300px" } as const}>
                <ArticleView
                  article={ARTICLE_CONTENT}
                  content={null}
                  loading
                  error={null}
                  onBack={noop}
                  onClose={noop}
                  onSymbolClick={noop}
                />
              </Box>
            </Specimen>
            <Specimen label="Error" detail="Alert plus the retry button under the body.">
              <Box style={{ ...ARTICLE_FRAME, height: "300px" } as const}>
                <ArticleView
                  article={ARTICLE_CONTENT}
                  content={null}
                  loading={false}
                  error="Article fetch failed"
                  onBack={noop}
                  onClose={noop}
                  onSymbolClick={noop}
                  onRetryArticle={noop}
                />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
