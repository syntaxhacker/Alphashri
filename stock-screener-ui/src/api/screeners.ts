import { fetchWithAuth } from "../state/auth";
import type { ScreenerOption, SortDirection } from "../types";

import { apiErrorFromResponse } from "./apiError";
import { API_BASE } from "@/api/config";
const SCREENERS_API = `${API_BASE}/api/screeners`;

// Shared !ok handler: the server's prose detail (or the fallback) as a typed ApiError.
async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;
  throw await apiErrorFromResponse(response, fallback);
}

export interface CreateScreenerPayload {
  name: string;
  description?: string;
  indicators?: string[];
  columns?: string[];
  filters?: Record<string, any>;
  default_sort?: { column: string; direction: SortDirection };
}

export async function createScreener(payload: CreateScreenerPayload): Promise<ScreenerOption> {
  const response = await fetchWithAuth(SCREENERS_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  await ensureOk(response, "Failed to create screener");
  return response.json();
}

export async function updateScreener(
  id: string,
  payload: Partial<CreateScreenerPayload>,
): Promise<ScreenerOption> {
  const response = await fetchWithAuth(`${SCREENERS_API}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  await ensureOk(response, "Failed to update screener");
  return response.json();
}

export async function deleteScreener(id: string): Promise<void> {
  const response = await fetchWithAuth(`${SCREENERS_API}/${id}`, {
    method: "DELETE",
  });
  await ensureOk(response, "Failed to delete screener");
}
