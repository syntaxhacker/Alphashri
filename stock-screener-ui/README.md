# Alphashri - Stock Trading Dashboard

A modern, multi-user stock trading dashboard with paper trading, backtesting, real-time market data, and strategy analysis built with SolidJS, TypeScript, and FastAPI.

## Tech Stack

### Frontend
- **SolidJS 1.9** - UI library (fine-grained reactivity, no virtual DOM)
- **TypeScript** - Type safety
- **Vite 8** - Build tool and dev server
- **Tailwind CSS 4** - Styling system
- **@solidjs/router** - Navigation
- **Custom subscriber stores** - State management (`createSubscriber()` in `src/state/`, `useStoreSubscription()` in `src/hooks/`)
- **Local `@/ui` components** - Semantic HTML + Tailwind primitives (no component-library dependency)
- **Tabler-style icons** - Inline SVG Solid components (`src/components/common/Icons.tsx`)

### Backend
- **FastAPI** - Python web framework
- **SQLite** - Database
- **PyJWT** - Authentication
- **Pandas/NumPy** - Data processing
- **pytest** - Testing framework
- **uv** - Python package manager (optional)

### Development Tools
- **Bun** - Package manager and runtime
- **Playwright** - E2E testing
- **Vitest** - Unit testing
- **Storybook** - Component documentation
- **Oxlint/Oxfmt** - Linting and formatting

## Prerequisites

- **Node.js** >= 18 (or Bun runtime)
- **Python** >= 3.10
- **Bun** (recommended) or npm/yarn
- **uv** (recommended) or pip for Python package management

### Installing uv (Optional but Recommended)

```bash
# macOS/Linux
curl -LsSf https://astral.sh/uv/install.sh | sh

# Or using pip
pip install uv

# Verify installation
uv --version
```

## Quick Start

### 1. Install Dependencies

```bash
# Install frontend dependencies
bun install

# Install backend dependencies (choose one)
# Option 1: Using uv (recommended)
uv pip install -r api/requirements.txt

# Option 2: Using pip
pip install -r api/requirements.txt
```

### 2. Environment Setup

Create a `.env` file in the root directory:

```bash
# Optional: OpenRouter API key for LLM features
OPENROUTER_API_KEY=your_api_key_here
```

### 3. Start the Application

The easiest way to start both API and UI servers:

```bash
./start.sh
```

This will start:
- **API Server**: http://localhost:8765
- **UI Dashboard**: http://localhost:5173

Logs are written to `logs/alphashri.log`. Tail them with:
```bash
./start.sh logs
tail -f logs/alphashri.log
```

The API runs under a supervisor: if uvicorn dies, `start.sh` restarts it with
exponential backoff (`API_RESTART_BACKOFF` in the shell environment, default 2s,
doubling to a 60s cap and reset after 5 minutes of uptime) and appends the
restart reason to the log. `./start.sh restart` uses a stop-file handshake so a
deliberate restart is not mistaken for a crash, and shutdown waits up to 15s for
uvicorn's graceful lifespan/background-task cleanup before escalating to
SIGKILL. Each start rotates the previous log to `logs/alphashri.log.1` (kept for
post-mortems) instead of truncating it.

Available modes/commands:

```bash
./start.sh              # background start (API + UI, reload on)
./start.sh dev          # foreground, hot reload on, Ctrl+C to stop
./start.sh prod         # foreground, NO reload (production)
./start.sh restart      # restart (./start.sh restart prod for no reload)
./start.sh stop         # stop API + UI + bots
./start.sh status       # show API/UI/bot status
./start.sh logs         # tail API log
./start.sh bots start   # start all bots
./start.sh bots stop    # stop all bots
```

Useful environment overrides: `START_BOTS=true`, `API_PORT`, `API_HOST`,
`API_LOG`, `RELOAD_FLAG=""` (disable reload). See `./start.sh` for details.

### 4. Alternative: Start Services Individually

```bash
# Terminal 1: Start API server
uvicorn api_server_fastapi:app --host 127.0.0.1 --port 8765 --reload

# Terminal 2: Start UI dev server
bun run dev
```

## Available Scripts

### Development
```bash
bun run dev              # Start Vite dev server
bun run build            # Build for production
bun run preview          # Preview production build
```

### Testing

#### Frontend Tests (Playwright & Vitest)
```bash
bun run test             # Run Vitest unit/component tests (src)
bun run test:e2e         # Run Playwright E2E tests (tests/e2e)
bun run test:ui          # Run Playwright with UI
bun run test:headed      # Run Playwright in headed mode
bun run test:report      # Show Playwright report
```

#### Backend Tests (pytest)
```bash
# Using uv (recommended)
uv run pytest                    # Run all tests
uv run pytest -v                 # Verbose output
uv run pytest tests/             # Run specific test directory
uv run pytest -k "test_name"     # Run tests matching pattern
uv run pytest --cov              # Run with coverage

# Using pip
pytest                           # Run all tests
pytest -v                        # Verbose output
pytest tests/                    # Run specific test directory
```

### Code Quality
```bash
bun run lint             # Run Oxlint
bun run lint:fix         # Fix linting issues
bun run format           # Format code with Oxfmt
bun run format:check     # Check formatting
bun run check:duplicates # Check for code duplication
bun run check:unused     # Check for unused code
bun run check:deps       # Check for unused dependencies
bun run check:all        # Run all checks
```

### Storybook
```bash
bun run storybook         # Start Storybook dev server (port 6006)
bun run build-storybook   # Build Storybook static files
```

### Evidence
```bash
bun run audit:evidence        # Gate committed screenshots (dimensions, hashes, stale head)
bun run audit:evidence --fix  # Refresh only stale manifest heads to HEAD, then gate
```
`--fix` (alias `audit:evidence:fix`) rewrites just the manifest `head`; pixels and
hashes are untouched, and it refuses while `src/api` has uncommitted changes.
See `docs/SCREENSHOT_EVIDENCE.md`.

## Project Structure

```
stock-screener-ui/
├── src/
│   ├── api/              # API client and services
│   ├── components/       # Feature components
│   │   ├── auth/         # Authentication components
│   │   ├── backtest/     # Backtesting UI
│   │   ├── bots/         # Trading bot components
│   │   ├── chart/        # Chart components
│   │   ├── common/       # Shared components (TanStackTable, compact, states)
│   │   ├── layout/       # Layout components
│   │   ├── options/      # Options trading
│   │   ├── paper-trading/# Paper trading UI
│   │   ├── screener/     # Stock screener
│   │   ├── strategies/   # Strategy management
│   │   └── ...
│   ├── pages/            # Page-level routing targets
│   ├── hooks/            # Shared hooks (useStoreSubscription, useFetch, usePolling, …)
│   ├── state/            # Subscriber stores; store/ holds Solid slices
│   ├── ui/               # Local design system (Box/Flex/Button/… + palette.ts)
│   ├── types/            # TypeScript types
│   ├── utils/            # Utility functions
│   ├── config/           # constants.ts, theme.ts, backtestDefaults.ts
│   ├── tailwind.css      # Tailwind 4 theme mirror of palette.ts
│   └── App.tsx           # Router + route table
├── api/                  # Backend API modules
├── db/                   # SQLite database
├── tests/                # Test files
├── .storybook/           # Storybook configuration
├── public/               # Static assets
└── dist/                 # Production build output
```

## Features

### Paper Trading
- Virtual trading with real market data
- Track positions, orders, and trade history
- Performance analytics and journaling

### Backtesting
- Test trading strategies against historical data
- Visualize strategy performance
- Compare multiple strategies
- Walk-forward validation via `POST /api/backtest/walkforward` (rolling train/test windows over the candle adapters)

### Stock Screener
- Filter stocks by various criteria
- Custom screening strategies
- Real-time data updates

### Sector Analysis
- Sector performance dashboard with treemap and movers
- Cross-sector correlation heatmap
- Sector beta vs benchmark (NIFTY 50 / SPY)
- Relative strength rankings with rotation timeline
- Support for India (NIFTY sectors) and US (sector ETFs) markets

### Strategy Management
- Create and manage trading strategies
- Strategy variations and testing
- Performance tracking

### Journal & Analytics
- Daily trading journal
- Symbol performance analysis
- Performance summary reports

### Global Search (⌘K Spotlight)
- Press ⌘K / Ctrl+K anywhere to search stocks, ETFs, sectors and indices (with sector/index icons), themes, pages, and actions, with recents
- When the Market panel is mounted, market picks delegate to it in place; otherwise the palette routes to Market with the pick as a pending patch

### Home Desk Presets
- The Home **Presets** menu applies a layout to a new Desk tab — Trading, Research, Macro, Monitor (India), USA Monitor, Minimal, Swing, and Intraday (India: intraday setup board, sector tailwind, intraday patterns, and intraday alerts)

## Authentication

### Development Mode (Default)
```bash
REQUIRE_AUTH=false ./start.sh
```
API works without login, defaults to admin user.

### Production Mode
```bash
REQUIRE_AUTH=true ./start.sh
```
All protected endpoints require valid JWT token.

### Default Credentials
After migration:
- **Email**: `admin@alphashri.dev`
- **Password**: `admin123`

⚠️ **Change the password after first login!**

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `REQUIRE_AUTH` | `false` | Require authentication for API |
| `API_PORT` | `8765` | API server port |
| `UI_HOST` | `127.0.0.1` | UI host binding |
| `UI_PORT` | `5173` | UI server port |
| `LOG_FILE` | `/tmp/alphashri.log` | Log file path |
| `JWT_SECRET_KEY` | (random) | JWT signing key (change in production!) |
| `OPENROUTER_API_KEY` | - | API key for LLM features |
| `CHART_FETCH_TIMEOUT_SEC` | `8` | Hard cap in seconds on one symbol-chart candle fetch; `0` disables the cap |
| `CHART_RESULTS_ENRICH_TIMEOUT_SEC` | `10` | Overall deadline in seconds for batch /api/chart-patterns/results card candle enrichment; `0` disables the cap |
| `PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT` | `70` | Percent of the Upstox api minute/30-min budget reserved for scans and interactive reads; live-pattern seeding pauses below it (clamped 0..95) |
| `UPSTOX_API_BUDGET_RESERVE_PCT` | `50` | Percent of the Upstox api minute/30-min budget reserved for interactive reads; screener prewarm and bootstrap auto-scan pause below it |
| `DASHBOARD_SPARK_BUDGET_RESERVE_PCT` | `50` | Percent of the Upstox api budget reserved for interactive reads; dashboard spark fetches are skipped below it |
| `NIFTY_SPOT_V3_UNAVAILABLE_TTL_SEC` | `300` | After a NIFTY spot v3 404, skip v3 for this many seconds and fall back to v2/ws; `0` disables the cache |
| `RESOURCE_LOG_INTERVAL_SEC` | `300` | Seconds between `[resources]` RSS/threads/fds log samples; `0` disables (skipped in CI) |
| `RESOURCE_MONITOR_RSS_WARN_MB` | `0` (off) | High-water RSS threshold in MB for the memory valve: one structured warning + one shed of rebuildable in-memory caches per crossing, re-armed on recovery; `0` disables |
| `RESOURCE_MONITOR_RSS_WARN_COOLDOWN_SEC` | `300` | Minimum seconds between two memory-valve actions (a fast re-cross is throttled) |
| `RESOURCE_MONITOR_RSS_INTERVAL_SEC` | `30` | RSS check cadence while the memory valve is enabled (capped by `RESOURCE_LOG_INTERVAL_SEC`) |
| `OPTIONS_PAPER_PASSWORD` | legacy default in `options_paper/book.py` | Password for the dedicated options-paper account created by `python -m options_paper.runner setup` |
| `BACKTEST_ENGINE` | `candle` (unset) | Retired engine selector: candle is the only engine. Explicit `candle` is accepted for one release; any other value errors |

### Recordings Archive

Recorded market-session JSON/JSONL files under `experiments/data/` are archived
daily to GitHub Releases by `scripts/archive_recordings.py` (local, authenticated
`gh` CLI; monthly release tag `recordings-YYYY-MM`). Run manually or via the
user systemd timer in `scripts/systemd/`. If the keyring is unavailable (e.g.
under systemd), provide `GH_TOKEN` or `GITHUB_TOKEN` in a private env file such
as `~/.config/alphashri-recordings.env` (chmod 600, not committed). See
`docs/RECORDINGS_ARCHIVE.md`.

## API Endpoints

### Authentication
- `POST /api/auth/register` - Create account
- `POST /api/auth/login` - Login, get JWT tokens
- `POST /api/auth/logout` - Logout, revoke session
- `GET /api/auth/me` - Get current user info

### Paper Trading
- `GET /api/paper/portfolio` - Portfolio status
- `GET /api/paper/positions` - Open positions
- `GET /api/paper/trades` - Trade history
- `POST /api/paper/order` - Place order
- `POST /api/paper/close` - Close position

### Journal
- `GET /api/paper/journal/summary` - Performance summary
- `GET /api/paper/journal/symbols` - Symbol performance
- `GET /api/paper/journal/daily` - Daily report

### Sector
- `GET /api/sector/performance?market=india|america` - Sector performance summary
- `GET /api/sector/correlation?market=india|america&lookback_days=90` - Sector correlation matrix, beta vs benchmark, relative strength rankings, and rotation timeline

## Database

SQLite database stored at `db/alphashri.db`

User data is stored in user-scoped directories:
- Journals: `journals/{user_id}/`
- Trade logs: `trade_logs/{user_id}/`

## Development Workflow

1. **Start development**: `./start.sh`
2. **Make changes** to the code (hot reload enabled)
3. **Run frontend tests**: `bun run test`
4. **Run backend tests**: `uv run pytest` or `pytest`
5. **Check code quality**: `bun run check:all`
6. **View components**: `bun run storybook`
7. **Build for production**: `bun run build`

## Contributing

1. Create a feature branch
2. Make your changes
3. Run tests and linting: `bun run check:all`
4. Submit a pull request

## Architecture Notes

- **Frontend-Backend Separation**: The UI is completely separate from the Python backend, communicating via REST API
- **User Isolation**: Each user has isolated data directories for journals and trade logs
- **Authentication**: JWT-based auth with optional requirement (disabled by default for development)
- **State Management**: Custom subscriber stores — `createSubscriber()` (a `Set` of callbacks + `notify()`) paired with the `useStoreSubscription()` hook in `src/hooks/` for component subscriptions. `src/state/store/` holds two small Solid `createStore` slices (app + notifications); state is not reducer-based and no external state library is used.
- **Component System**: local `@/ui` semantic HTML + Tailwind components (no external component library); colors single-sourced in `src/ui/palette.ts` and mirrored in `src/tailwind.css`
- **Testing Strategy**: Playwright for E2E, Vitest for unit tests, Storybook for component testing

## Troubleshooting

### Port already in use
```bash
# The start.sh script handles this automatically
# Or manually kill processes:
lsof -ti:8765 | xargs kill -9  # API port
lsof -ti:5173 | xargs kill -9  # UI port
```

### Database issues
```bash
# Reset database (WARNING: deletes all data)
rm db/alphashri.db
# Restart the app to recreate
./start.sh
```

### Dependency issues
```bash
# Frontend: Clean install
rm -rf node_modules bun.lockb
bun install

# Backend: Using uv (recommended)
uv pip install -r api/requirements.txt --upgrade
uv pip install -r api/requirements.txt --reinstall

# Backend: Using pip
pip install -r api/requirements.txt --upgrade
pip install -r api/requirements.txt --force-reinstall
```

## License

Private project - All rights reserved

## Support

For issues and feature requests, please check the existing documentation in:
- `TODO.md` - Known issues and planned features
- `TESTING_ROADMAP.md` - Testing strategy
- `AGENTS.md` § Backtest Engine - Backtesting implementation details (default `candle` engine, rollback, walk-forward)
