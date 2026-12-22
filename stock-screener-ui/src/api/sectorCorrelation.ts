import { fetchWithAuth } from "../state/auth";
import { jsonOrThrow } from "./utils/request";
import { API_ENDPOINTS } from "./config";
import { dedupeInFlight } from "./requestDedupe";
import type { SectorCorrelationResponse } from "../types/sector";

export type { SectorCorrelationSector, SectorCorrelationResponse } from "../types/sector";

export async function fetchSectorCorrelation(params: {
  market: "india" | "america";
  lookback_days: number;
}): Promise<SectorCorrelationResponse> {
  const url = `${API_ENDPOINTS.SECTOR}/correlation?market=${params.market}&lookback_days=${params.lookback_days}`;
  // Every correlation window mounts at once and the store asks for the same
  // (market, lookback): one network flight serves all of them.
  const result = await dedupeInFlight(
    `sector-correlation\u0000${url}`,
    async () => {
      const response = await fetchWithAuth(url);
      return jsonOrThrow<SectorCorrelationResponse>(
        response,
        "Failed to fetch sector correlation data",
      );
    },
  );
  if (result === null) throw new Error("Sector correlation request cancelled");
  return result;
}
