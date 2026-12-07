import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import { NewsList } from "@/components/news/NewsList";
import type { NewsItem } from "@/components/news/news-types";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { STORY_NEWS_GROUPS, STORY_NEWS_SOURCES } from "./fixtures";

const meta: Meta = {
  title: "App/Window/NewsFeed",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presentational core the news window mounts: NewsList from src/components/news/NewsList.tsx, " +
          "which NewsFeedPanel (src/components/window/panels/newsFeed.tsx:41) renders with props from " +
          "useNewsList. The wrapper owns that fetch and is not mounted here; NewsList itself is pure " +
          "props (grouped items, source options, expanded set) driven by signals in this story. Article " +
          "clicks land on a story readout instead of window.open.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function newsStory(opts: {
  loading: boolean;
  error: string | null;
  groups: Record<string, NewsItem[]>;
  ids: string;
}) {
  return solidStory(() => {
    const [source, setSource] = createSignal("all");
    const [expanded, setExpanded] = createSignal<Set<string>>(new Set(Object.keys(opts.groups)));
    const [last, setLast] = createSignal("—");
    const toggle = (name: string) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return next;
      });
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={880}>
          <DemoPanel title="News feed" testId={`story-news-${opts.ids}-frame`}>
            <div style={{ height: "420px" }}>
              <NewsList
                loading={opts.loading}
                error={opts.error}
                selectedSource={source()}
                selectedSourceName={
                  STORY_NEWS_SOURCES.find((option) => option.value === source())?.label
                }
                sourceData={STORY_NEWS_SOURCES}
                selectedArticle={null}
                onSourceChange={setSource}
                onRefresh={() => setLast("refresh requested (no fetch in a story)")}
                onArticleClick={(item) => setLast(`opened: ${item.headline}`)}
                groupedNewsItems={opts.groups}
                sourceNames={Object.keys(opts.groups)}
                expandedSources={expanded()}
                toggleSourceExpanded={toggle}
              />
            </div>
            <Text size="xs" c="dimmed" data-testid={`story-news-${opts.ids}-last`}>
              Last action: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Loaded: Story = {
  name: "NewsList (news.feed core) · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Three frozen stories grouped by source with both groups expanded; the source select and " +
          "group toggles are signal-driven, and the count line tracks the visible stories.",
      },
    },
  },
  render: () => newsStory({ loading: false, error: null, groups: STORY_NEWS_GROUPS, ids: "loaded" }),
};

export const Loading: Story = {
  name: "NewsList (news.feed core) · loading",
  parameters: {
    docs: {
      description: { story: "Initial load with no grouped items yet holds the skeleton instead of an empty feed." },
    },
  },
  render: () => newsStory({ loading: true, error: null, groups: {}, ids: "loading" }),
};

export const ErrorState: Story = {
  name: "NewsList (news.feed core) · error",
  parameters: {
    docs: {
      description: { story: "A failed fetch renders its message in the feed body, not a blank panel." },
    },
  },
  render: () =>
    newsStory({ loading: false, error: "News service down", groups: {}, ids: "error" }),
};

export const Empty: Story = {
  name: "NewsList (news.feed core) · empty",
  parameters: {
    docs: {
      description: { story: "A settled empty feed shows the explicit 'No news available' state with refresh enabled." },
    },
  },
  render: () => newsStory({ loading: false, error: null, groups: {}, ids: "empty" }),
};
