import type { StrategyRunnerConfig } from "../types/strategyRunner";
import { fetchWithAuth } from "../state/auth";

const API_BASE = "";

export async function runStrategyRunner(
  config: StrategyRunnerConfig,
  signal?: AbortSignal,
): Promise<any> {
  const response = await fetchWithAuth(`${API_BASE}/api/strategy-runner/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
    signal,
  });

  if (!response.ok) {
    throw new Error(`Strategy runner failed: ${response.status}`);
  }

  return response.json();
}
