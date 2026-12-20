import { createMemo, type Accessor } from "solid-js";
import { homeMarketDescriptor, normalizeHomeMarket } from "@/config/homeMarket";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";
import { CatalystRadarPanel } from "../../catalyst/CatalystRadarPanel";

/** The catalyst list is market-wide; only the header freshness clock follows the Home market timezone. */
function CatalystRadarWindow(props: { context: Accessor<DockPanelContext> }) {
  const descriptor = createMemo(() =>
    homeMarketDescriptor(normalizeHomeMarket(props.context().market ?? "india")),
  );
  return <CatalystRadarPanel timezone={descriptor().timezone} clockLabel={descriptor().clockLabel} />;
}

export const CATALYST_RADAR_PANEL: DockPanelSpec = {
  id: "catalyst.radar",
  page: "report",
  title: "CATALYST RADAR",
  size: 1,
  minWidth: 320,
  singleton: true,
  requires: [],
  mount: (ctx: Accessor<DockPanelContext>) => <CatalystRadarWindow context={ctx} />,
};
