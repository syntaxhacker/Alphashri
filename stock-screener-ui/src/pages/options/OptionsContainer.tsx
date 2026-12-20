import { createSignal } from "solid-js";
import { Box } from "@/ui";
import { useOptionsState } from "../../hooks/useOptionsState";
import { OptionsPage } from "../../components/options/OptionsPage";

export function OptionsContainer() {
  const options = useOptionsState();
  const [activeTab, setActiveTab] = createSignal<string>("chain");

  // Load positions the first time their tab opens, matching the workspace
  // dock's lazy positions read. Fetching on mount instead fired the
  // broker-auth 401 (a normal not-connected state, latched quiet inside
  // `getPositions`) into the console on every landing, panel hidden or not.
  let positionsRequested = false;
  const handleTabChange = (tab: string) => {
    if (tab === "positions" && !positionsRequested) {
      positionsRequested = true;
      void options.fetchPositions();
    }
    setActiveTab(tab);
  };

  return (
    <Box
      id="options-container"
      data-testid="options-container"
      px={2}
      py={1}
      className="flex h-full w-full min-h-0 flex-1 flex-col overflow-hidden"
    >
      <OptionsPage activeTab={activeTab()} setActiveTab={handleTabChange} {...options} />
    </Box>
  );
}
