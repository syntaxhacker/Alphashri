import type { Meta, StoryObj } from "@storybook/html-vite";
import { Group, Stack } from "@/ui";
import { SentimentBadge } from "@/components/news/SentimentBadge";
import { ImpactScore } from "@/components/news/ImpactScore";
import { TradeIdeaCard } from "@/components/news/TradeIdeaCard";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";

const meta: Meta = {
  title: "ShellHomeNews/News/BadgesAndTradeIdeas",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The small news primitives, each a pure prop render: SentimentBadge maps its label " +
          "through SENTIMENT_CONFIG (unknown labels fall back to the neutral config, a missing " +
          "sentiment renders nothing), ImpactScore tiers at 7 and 4 in both the paper progress " +
          "form and the compact badge form, and TradeIdeaCard colours LONG success and everything " +
          "else error. Fixture items come from news-types; behaviour is pinned by " +
          "SentimentBadge.test.tsx, ImpactScore.test.tsx and TradeIdeaCard.test.tsx.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SentimentBadgeTones: Story = {
  name: "SentimentBadge — tones and gaps",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="SentimentBadge"
          detail="One badge per known sentiment; unknown labels borrow the neutral config"
          meta="BULLISH / BEARISH / NEUTRAL"
          testId="story-sentiment-frame"
        >
          <Stack gap="md">
            <Specimen label="Known sentiments" detail="The label is rendered verbatim inside the badge.">
              <Group gap="sm" align="center">
                <SentimentBadge sentiment="BULLISH" />
                <SentimentBadge sentiment="BEARISH" />
                <SentimentBadge sentiment="NEUTRAL" />
              </Group>
            </Specimen>
            <Specimen label="Unknown sentiment" detail="Falls back to neutral colours and the minus icon.">
              <SentimentBadge sentiment="MIXED" />
            </Specimen>
            <Specimen label="Missing sentiment" detail="Renders nothing at all — the gap below is the specimen.">
              <SentimentBadge sentiment={undefined} />
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ImpactScoreTiers: Story = {
  name: "ImpactScore — tiers, compact and missing",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="ImpactScore"
          detail="High at 7+, moderate at 4+, low below; compact form is the list-row badge"
          meta="score /10"
          testId="story-impact-frame"
        >
          <Stack gap="md">
            <Specimen label="Full form" detail="Paper card with progress bar and tier label.">
              <Group gap="md" align="flex-start">
                <ImpactScore score={8} />
                <ImpactScore score={5} />
                <ImpactScore score={2} />
              </Group>
            </Specimen>
            <Specimen label="Boundary tiers" detail="7 is already high; 4 is already moderate.">
              <Group gap="sm" align="center">
                <ImpactScore score={7} compact />
                <ImpactScore score={4} compact />
                <ImpactScore score={3} compact />
              </Group>
            </Specimen>
            <Specimen label="Missing score" detail="Renders nothing — no fabricated zero.">
              <ImpactScore score={undefined} />
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const TradeIdeaCards: Story = {
  name: "TradeIdeaCard — LONG, SHORT and silent reasoning",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="TradeIdeaCard"
          detail="Direction badge, symbol and optional reasoning line"
          meta="LONG / SHORT"
          testId="story-trade-idea-frame"
        >
          <Stack gap="md">
            <Specimen label="Long and short" detail="LONG is success-filled; SHORT takes the error fill.">
              <Stack gap="sm">
                <TradeIdeaCard
                  idea={{
                    symbol: "RELIANCE",
                    direction: "LONG",
                    reasoning: "Beat plus margin expansion; buy on a sustained trade above the results-day high.",
                  }}
                />
                <TradeIdeaCard
                  idea={{
                    symbol: "TCS",
                    direction: "SHORT",
                    reasoning: "Defensive IT names lagged the index after the RBI decision.",
                  }}
                />
              </Stack>
            </Specimen>
            <Specimen label="No reasoning" detail="The reasoning line simply does not render.">
              <TradeIdeaCard idea={{ symbol: "INFY", direction: "LONG", reasoning: "" }} />
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
