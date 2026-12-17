import { Show, lazy } from "solid-js";
import { useLocation } from "@solidjs/router";
import { Box } from "@/ui";

const OptionsContainer = lazy(() =>
  import("./OptionsContainer").then((m) => ({ default: m.OptionsContainer })),
);
const OptionsWorkspaceContainer = lazy(
  () => import("../../components/options/workspace/OptionsWorkspaceContainer"),
);

const LEGACY_PARAM = "legacy";

/**
 * `/options` entry. `?legacy=1` is the rollback switch; it mounts the old page
 * alone. Every other query (including `?s=`, `?underlying=` and `?expiry=`) is
 * left in place for the workspace to read.
 */
export function OptionsWorkspacePage() {
  const location = useLocation();
  const legacy = () => new URLSearchParams(location.search).get(LEGACY_PARAM) === "1";

  return (
    <Show
      when={legacy()}
      fallback={
        <Box data-testid="options-workspace-page" className="contents">
          <OptionsWorkspaceContainer />
        </Box>
      }
    >
      <Box data-testid="options-legacy-page" className="contents">
        <OptionsContainer />
      </Box>
    </Show>
  );
}

export default OptionsWorkspacePage;
