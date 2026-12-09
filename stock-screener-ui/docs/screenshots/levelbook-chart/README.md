# LevelBook chart evidence

Route: `/chart/LALPATHLAB` (1D, India). Captured from the running app with the
real QA session; no mocked payloads.

| State | 1600×1000 | 390×844 |
|---|---|---|
| Loaded, default indicator prefs | `levelbook-chart-1600.png` | `levelbook-chart-390.png` |
| S/R zones enabled from the Indicators menu | `levelbook-chart-zones-1600.png` | `levelbook-chart-zones-390.png` |
| Zoomed in, LevelBook level outside the visible range | `levelbook-chart-offscreen-1600.png` | `levelbook-chart-offscreen-390.png` |
| After clicking the edge badge (`Fit levels`) | `levelbook-chart-fit-1600.png` | `levelbook-chart-fit-390.png` |

A fresh session has the `S/R zones` indicator row pref at its default (off), so
the zones state is captured after enabling that row. When enabled, the legend
lists `Support`/`Resistance` with their edge prices, the `S/R` chip is visible,
and both LevelBook bands render with on-canvas labels.

The off-screen badge is a button: activating it expands the price scale until
every visible LevelBook level fits and the badge disappears. The bottom badge
row sits above the time-axis band (measured at 390: badge bottom 686 px,
time-axis top 714 px), so month labels are never covered. The loaded state also
shows the warning-tone `Levels · 02 Dec` freshness chip when the snapshot
predates the current IST session.

The machine-readable index (dimensions, sha256, states) is `manifest.json`.
