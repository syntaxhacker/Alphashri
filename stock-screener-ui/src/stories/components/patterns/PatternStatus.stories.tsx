import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Group, Stack, Text } from "@/ui";
import { JobStatus } from "@/components/patterns/JobStatus";
import { PatternGridSkeleton, PatternSkeleton } from "@/components/patterns/PatternSkeleton";
import { QualityBadge } from "@/components/patterns/QualityBadge";
import { PatternTags } from "@/components/patterns/rowBadges";
import { ScanCacheChip, ScanProgress, ReusedScanNotice } from "@/components/patterns/ScanProgress";
import { ScanStats } from "@/components/patterns/ScanStats";
import { ScrollSidewaysCue } from "@/components/patterns/ScrollSidewaysCue";
import { StatusBadge } from "@/components/patterns/StatusBadge";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import { makeJob, MIXED_CACHE_JOB, REUSED_JOB, STORY_SUMMARY } from "./fixtures";

const FIXTURE_LABEL = "frozen job/summary payloads · 2026-09-30 session";

const meta: Meta = {
  title: "Patterns/Badges, Scan Status and Skeletons",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Small pattern controls and scan-state surfaces: QualityBadge, StatusBadge and PatternTags " +
          "(rowBadges) badges; JobStatus, ScanProgress with ScanCacheChip/ReusedScanNotice, and ScanStats " +
          "scan read-outs; PatternSkeleton / PatternGridSkeleton loading placeholders; and ScrollSidewaysCue. " +
          "Excluded: the pure rowBadges helpers (rowTags, hasTag, shortIstDate, fullDate) — logic with no " +
          "rendered surface, covered by rowBadges.test.tsx; constants such as scan-timing values are likewise " +
          "test-covered, not story material.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const QualityAndStatusBadges: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Quality and status badges" detail={FIXTURE_LABEL} meta="all tiers · statuses · unknown fallbacks · display override" testId="story-pattern-badges-frame">
          <Stack gap="md">
            <Specimen label="QualityBadge tiers">
              <Group gap="xs" align="center" wrap="wrap">
                <QualityBadge quality="textbook" />
                <QualityBadge quality="strong" />
                <QualityBadge quality="fair" />
                <QualityBadge quality="marginal" />
                <QualityBadge quality="weird" />
                <QualityBadge quality={null} />
              </Group>
            </Specimen>
            <Specimen label="StatusBadge statuses">
              <Group gap="xs" align="center" wrap="wrap">
                <StatusBadge status="confirmed" />
                <StatusBadge status="forming" />
                <StatusBadge status="failed" />
                <StatusBadge status="marginal" />
                <StatusBadge status={null} />
                <StatusBadge status="failed" display={{ label: "ARMED", tone: "info", tooltip: "pattern armed, awaiting trigger" }} />
              </Group>
            </Specimen>
            <Specimen label="PatternTags (rowBadges)" detail="ETF badge suppressed when showEtf is false; untagged rows render nothing.">
              <Group gap="md" align="center" wrap="wrap">
                <PatternTags tags={["F&O"]} symbol="RELIANCE" testIdPrefix="story-watch" compact />
                <PatternTags tags={["ETF"]} symbol="NIFTYBEES" testIdPrefix="story-watch" compact />
                <PatternTags tags={["F&O", "ETF"]} symbol="BOTH" testIdPrefix="story-watch" compact />
                <PatternTags tags={["F&O", "ETF"]} symbol="AAA" testIdPrefix="story-list" showEtf={false} compact />
                <PatternTags tags={null} symbol="PLAIN" testIdPrefix="story-watch" compact />
              </Group>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const JobStatusVariants: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Job status" detail={FIXTURE_LABEL} meta="idle · running · queued · completed · failed · cancelled" testId="story-job-status-frame">
          <Stack gap="sm">
            <Specimen label="Idle"><JobStatus job={null} queuePosition={null} scanning={false} /></Specimen>
            <Specimen label="Running"><JobStatus job={makeJob()} queuePosition={null} scanning /></Specimen>
            <Specimen label="Queued at position 2">
              <JobStatus job={makeJob({ status: "queued", queue_position: 2, total: 0, done: 0 })} queuePosition={2} scanning={false} />
            </Specimen>
            <Specimen label="Completed through a session">
              <JobStatus job={makeJob({ status: "completed", data_through: "2026-09-30", reused: true })} queuePosition={null} scanning={false} />
            </Specimen>
            <Specimen label="Failed">
              <JobStatus job={makeJob({ status: "failed", error: "candle fetch timed out" })} queuePosition={null} scanning={false} />
            </Specimen>
            <Specimen label="Cancelled">
              <JobStatus job={makeJob({ status: "cancelled" })} queuePosition={null} scanning={false} />
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ScanProgressAndCache: Story = {
  render: () =>
    solidStory(() => {
      const [forced, setForced] = createSignal("force re-run not clicked yet");
      const force = () => setForced("force re-run clicked (story callback)");
      return (
        <DemoStack>
          <DemoPanel title="Scan progress and cache chips" detail={FIXTURE_LABEL} meta="running variants · queued · reused · mixed cache" testId="story-scan-progress-frame">
            <Stack gap="md">
              <Specimen label="ScanProgress · block" detail="Idle and finished scans render nothing; only live states appear.">
                <Stack gap="xs">
                  <ScanProgress job={makeJob({ started_at: new Date(Date.now() - 46_000).toISOString() })} scanning variant="block" universe="nifty500" timeframe="1D" />
                  <ScanProgress job={makeJob({ status: "queued", done: 0, total: 0, queue_position: 2 })} scanning={false} variant="banner" universe="nifty50" timeframe="1h" />
                  <ScanProgress job={makeJob({ total: 0, done: 0 })} scanning variant="inline" universe="nifty50" timeframe="1h" />
                </Stack>
              </Specimen>
              <Specimen label="ScanCacheChip" detail="Fresh, reused (with force re-run) and partially candle-cached jobs.">
                <Group gap="md" align="center" wrap="wrap">
                  <ScanCacheChip job={makeJob({ status: "completed", done: 500 })} />
                  <ScanCacheChip job={REUSED_JOB} onForceRefresh={force} />
                  <ScanCacheChip job={MIXED_CACHE_JOB} />
                  <ScanCacheChip job={null} />
                </Group>
              </Specimen>
              <Specimen label="ReusedScanNotice">
                <ReusedScanNotice job={REUSED_JOB} onForceRefresh={force} />
              </Specimen>
              <Text size="xs" c="secondary" aria-live="polite">{forced()}</Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ScanStatsStates: Story = {
  render: () =>
    solidStory(() => {
      const [picked, setPicked] = createSignal("no stat picked yet");
      return (
        <DemoStack>
          <DemoPanel title="Scan stats strip" detail={FIXTURE_LABEL} meta="loaded summary · null placeholders · bull/bear buttons" testId="story-scan-stats-frame">
            <Stack gap="md">
              <Specimen label="Loaded summary" detail="Bullish/bearish counts are buttons that filter the direction.">
                <ScanStats summary={STORY_SUMMARY} onSelect={(kind) => setPicked(`filtered to ${kind}`)} />
              </Specimen>
              <Specimen label="No summary yet" detail="Every stat falls back to an em-dash placeholder.">
                <ScanStats summary={null} />
              </Specimen>
              <Text size="xs" c="secondary" aria-live="polite">{picked()}</Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const SkeletonsAndCue: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern skeletons and scroll cue" detail={FIXTURE_LABEL} meta="full-route skeleton · grid-only variant · sideways cue" testId="story-pattern-skeleton-frame">
          <Stack gap="md">
            <Specimen label="PatternSkeleton" detail="Toolbar bands plus eight reserved cards at the real card height; height here is the story frame.">
              <Box style={{ height: "520px", display: "flex", "flex-direction": "column" }}>
                <PatternSkeleton />
              </Box>
            </Specimen>
            <Specimen label="PatternGridSkeleton" detail="Grid-only variant for the in-page loading state.">
              <Box style={{ height: "300px" }}>
                <PatternGridSkeleton />
              </Box>
            </Specimen>
            <Specimen label="ScrollSidewaysCue">
              <Group gap="md" align="center" wrap="wrap">
                <ScrollSidewaysCue testId="story-scroll-cue" />
                <ScrollSidewaysCue testId="story-scroll-cue-custom" label="Swipe for more columns" />
              </Group>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
