const isProd = import.meta.env.PROD;

const browserOrigin =
  typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "";

const browserWsOrigin =
  typeof window !== "undefined" && window.location?.host
    ? `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`
    : "";

// Dev requests stay same-origin: Vite proxies /api and /ws to the API.
// An absolute localhost URL breaks forwarded/Codespaces browsers.
export const API_BASE =
  import.meta.env.VITE_API_BASE_URL ||
  (isProd ? "https://alphashri-backend.onrender.com" : browserOrigin || "http://127.0.0.1:8765");

export const WS_BASE =
  import.meta.env.VITE_WS_BASE_URL ||
  (isProd ? "wss://alphashri-backend.onrender.com" : browserWsOrigin || "ws://127.0.0.1:8765");

// Endpoint-specific bases (for convenience)
export const API_ENDPOINTS = {
  SCREENER: `${API_BASE}/api/screener`,
  BACKTEST: `${API_BASE}/api/backtest`,
  PAPER: `${API_BASE}/api/paper`,
  AUTH: `${API_BASE}/api/auth`,
  SECTOR: `${API_BASE}/api/sector`,
  NEWS: `${API_BASE}/api/news`,
  SYMBOLS: `${API_BASE}/api/symbols`,
  MARKET_TICKER: `${API_BASE}/api/market-ticker`,
  CHART_PREVIEW: `${API_BASE}/api/chart/preview`,
  CORRELATION: `${API_BASE}/api/correlation/`,
  OPTIONS: `${API_BASE}/api/options`,
};
