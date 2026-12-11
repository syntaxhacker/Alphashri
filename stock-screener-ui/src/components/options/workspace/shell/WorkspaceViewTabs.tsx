import { Tabs } from "@/ui";
import type { OptionsView } from "@/types/optionsWorkspace";

export type { OptionsView } from "@/types/optionsWorkspace";

export const OPTIONS_VIEWS = ["build", "positions", "replay", "analytics"] as const satisfies readonly OptionsView[];

const LABELS: Record<OptionsView, string> = {
  build: "Build",
  positions: "Positions",
  replay: "Options replay",
  analytics: "Analytics",
};

export interface WorkspaceViewTabsProps {
  value: OptionsView;
  onChange: (view: OptionsView) => void;
  "data-testid"?: string;
  className?: string;
}

export function WorkspaceViewTabs(props: WorkspaceViewTabsProps) {
  return (
    <Tabs
      value={props.value}
      onChange={(value) => {
        if (value != null && (OPTIONS_VIEWS as readonly string[]).includes(value)) {
          props.onChange(value as OptionsView);
        }
      }}
      data-testid={props["data-testid"] ?? "options-view-tabs"}
      className={props.className}
    >
      <Tabs.List data-testid="options-view-tabs-list" className="h-8">
        {OPTIONS_VIEWS.map((view) => (
          <Tabs.Tab value={view} data-testid={`options-view-tab-${view}`} className="h-8">
            {LABELS[view]}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs>
  );
}
