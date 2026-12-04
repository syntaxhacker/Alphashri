import { fetchWithAuth } from "@/state/auth";
import { API_BASE } from "@/api/config";

export interface BrokerHealth {
  connected: boolean;
  broker: string;
  expires_at: string | null;
  expires_in_hours: number | null;
  source?: string | null;
}

/** A token / 401 / auth / expired / not-connected failure should surface a friendly reconnect hint. */
export function isTokenError(message: string): boolean {
  return /token|401|auth|expired|not connected/i.test(message);
}

/** Friendly, feed-specific reconnect message used by toasts and the feed alert. */
export function friendlyTokenMessage(feed: string): string {
  if (feed === "fyers") {
    return "Fyers token expired or missing. Reconnect Fyers in Settings → Brokers, then start the recorder.";
  }
  return `${feed} token expired or missing. Reconnect ${feed} in Settings → Brokers, then start the recorder.`;
}

export async function fetchBrokerHealth(
  broker: string,
  signal?: AbortSignal,
): Promise<BrokerHealth> {
  const url = `${API_BASE}/api/brokers/status?broker=${encodeURIComponent(broker)}`;
  const response = await fetchWithAuth(url, { signal });
  if (!response.ok) {
    throw new Error(`Broker status request failed: ${response.statusText}`);
  }
  return (await response.json()) as BrokerHealth;
}
