import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack } from "@/ui";
import { NavbarLinksGroup } from "@/components/layout/NavbarLinksGroup";
import { NavbarNested } from "@/components/layout/NavbarNested";
import { UserButton } from "@/components/layout/UserButton";
import {
  IconChartArea,
  IconChartLine,
  IconBuildingFactory,
  IconNews,
  IconChartDots,
} from "@/components/common/Icons";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import { ADMIN_USER, TRADER_USER, RouterFallback, StoryAuth, noop } from "./fixtures";

const meta: Meta = {
  title: "ShellHomeNews/Layout/Navigation",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "App shell navigation from src/components/layout: NavbarLinksGroup (one rail row), " +
          "NavbarNested (the full rail plus user/theme footer) and UserButton (avatar menu in that " +
          "footer). NavbarLinksGroup calls useNavigate on click; stories mount it under a no-op " +
          "RouterContext (the workspace-lane pattern) so clicks never leave Storybook — routing " +
          "itself is covered by NavbarLinksGroup.test.tsx and NavbarNested.test.tsx. NavbarNested " +
          "reads the session from AuthContext: the admin fixture shows all 18 entries including " +
          "Admin, the trader fixture hides Admin (17). The theme toggle is the real global " +
          "useColorScheme signal, so clicking it flips the Storybook colour scheme and persists " +
          "that choice. AppLayout, SidebarHeader and MarketTicker are not staged here — they own " +
          "router/polling/fetch effects; see ShellHomeNews/Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const RAIL_STYLE = {
  width: "260px",
  "max-width": "100%",
  border: "1px solid var(--color-fin-border)",
  "background-color": "var(--color-fin-surface)",
} as const;

const FRAME_STYLE = {
  width: "280px",
  "max-width": "100%",
  height: "600px",
  display: "flex",
  "flex-direction": "column",
  border: "1px solid var(--color-fin-border)",
  "background-color": "var(--color-fin-surface)",
} as const;

export const LinkGroupStates: Story = {
  name: "NavbarLinksGroup — active, inactive, collapsed",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <RouterFallback>
        <DemoPanel
          title="NavbarLinksGroup"
          detail="One rail row at expanded and collapsed widths"
          meta="Icon / label / active"
          testId="story-nav-links-frame"
        >
          <Stack gap="md">
            <Specimen label="Expanded" detail="Active row carries the primary inset bar; inactive rows are muted.">
              <Box style={RAIL_STYLE}>
                <NavbarLinksGroup icon={IconChartLine} label="Screener" link="/screener" active onNavigate={noop} />
                <NavbarLinksGroup icon={IconNews} label="News" link="/news" active={false} onNavigate={noop} />
                <NavbarLinksGroup icon={IconChartDots} label="Paper Trading" link="/paper" active={false} onNavigate={noop} />
              </Box>
            </Specimen>
            <Specimen label="Long labels wrap" detail="Sector Analysis keeps its full label at word boundaries inside the rail.">
              <Box style={RAIL_STYLE}>
                <NavbarLinksGroup icon={IconBuildingFactory} label="Sector Analysis" link="/sector" active onNavigate={noop} />
                <NavbarLinksGroup icon={IconChartArea} label="Strategy Runner" link="/strategy-runner" active={false} onNavigate={noop} />
              </Box>
            </Specimen>
            <Specimen label="Collapsed rail" detail="Icon only, centred, with a tooltip wrapper; the label moves to aria-label and title.">
              <Box style={{ ...RAIL_STYLE, width: "72px" } as const}>
                <NavbarLinksGroup icon={IconChartLine} label="Screener" link="/screener" active collapsed onNavigate={noop} />
                <NavbarLinksGroup icon={IconNews} label="News" link="/news" active={false} collapsed onNavigate={noop} />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
        </RouterFallback>
      </DemoStack>
    )),
};

export const NavbarAdminExpanded: Story = {
  name: "NavbarNested — admin, expanded, screener tab active",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="NavbarNested · admin"
          detail="All 18 rail entries including Admin; /screener/market activates the Screener entry"
          meta="AuthContext admin"
          testId="story-navbar-admin-frame"
        >
          <Specimen label="Expanded rail" detail="Fixed-height frame, as AppLayout stages it.">
            <Box style={FRAME_STYLE}>
              <RouterFallback>
                <StoryAuth user={ADMIN_USER}>
                  <NavbarNested activePath="/screener/market" onMobileNavigate={noop} />
                </StoryAuth>
              </RouterFallback>
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const NavbarTraderCollapsed: Story = {
  name: "NavbarNested — trader, collapsed rail",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="NavbarNested · trader collapsed"
          detail="17 entries (no Admin), icon-only rows, stacked user button and theme toggle in the footer"
          meta="AuthContext trader"
          testId="story-navbar-collapsed-frame"
        >
          <Specimen label="Collapsed rail" detail="Labels leave the tree; aria-labels keep every row nameable.">
            <Box style={{ ...FRAME_STYLE, width: "120px" } as const}>
              <RouterFallback>
                <StoryAuth user={TRADER_USER}>
                  <NavbarNested activePath="/news" collapsed onMobileNavigate={noop} />
                </StoryAuth>
              </RouterFallback>
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const UserButtonStates: Story = {
  name: "UserButton — expanded and collapsed",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="UserButton"
          detail="Footer account menu; display name falls back to the email prefix when unset"
          meta="Logout menu"
          testId="story-user-button-frame"
        >
          <Stack gap="md">
            <Specimen label="Expanded · named user" detail="Admin fixture with a display name. Opening the menu shows the Logout item.">
              <Box style={RAIL_STYLE}>
                <StoryAuth user={ADMIN_USER}>
                  <UserButton />
                </StoryAuth>
              </Box>
            </Specimen>
            <Specimen label="Expanded · unnamed user" detail="Trader fixture has no display name, so the email prefix is shown.">
              <Box style={RAIL_STYLE}>
                <StoryAuth user={TRADER_USER}>
                  <UserButton />
                </StoryAuth>
              </Box>
            </Specimen>
            <Specimen label="Collapsed" detail="Avatar only inside the narrow rail.">
              <Box style={{ ...RAIL_STYLE, width: "72px" } as const}>
                <StoryAuth user={TRADER_USER}>
                  <UserButton collapsed />
                </StoryAuth>
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
