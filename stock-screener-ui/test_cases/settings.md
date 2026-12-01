# Settings

## Navigation
- [ ] Sidebar "Settings" nav item is visible
- [ ] Clicking nav-settings navigates to `/settings`
- [ ] Settings page is visible after navigation
- [ ] Direct URL `/settings` loads settings page
- [ ] Active nav state updates when on settings page
- [ ] Navigation from settings to other views works

## Page Rendering
- [x] Settings page container is rendered with `data-testid="settings-page"`
- [x] Page title "Settings" is displayed
- [x] Page description text is displayed
- [x] Upstox analytics token card is rendered with "Upstox Analytics Token" title
- [x] Fyers connection card is rendered with "Fyers Connection" title
- [x] Market Ticker section is displayed

## Upstox Analytics Token Card
- [x] Configured status shows green "Configured" badge
- [x] Configured status shows "Upstox analytics token configured." helper text
- [x] Not-configured status shows red "Not configured" badge
- [x] Not-configured status shows "Upstox analytics token not configured — set it in the environment to load live data." helper text
- [x] Loading with no status shows "Checking" badge and "Checking the analytics token status." helper text
- [x] The card has no Connect, Disconnect or Refresh control (the token is set in the environment)

## Fyers Connection Card
- [x] Connected status shows green "Connected" badge
- [x] Connected status shows "Expires in Xh Ym" text
- [x] Connected status shows Disconnect button
- [x] Disconnected status shows red "Disconnected" badge
- [x] Disconnected status shows Connect button and helper text
- [x] Null/unknown status shows gray "Unknown" badge
- [x] Expired status (negative expires_in_hours) shows yellow "Expired" badge
- [x] Refresh button is visible and clickable

## Fyers Connect/Disconnect Flow
- [x] Clicking Connect button opens the Fyers auth URL
- [x] Clicking Disconnect button calls disconnectFyers API
- [x] Successful disconnect shows success notification
- [x] Failed disconnect shows error notification
- [x] Loading state disables buttons (data-loading attribute)
- [x] "fyers=connected" query param triggers success notification
- [x] "fyers=connected" query param triggers status refresh
- [x] Notification duration is 5000ms for both connect and disconnect

## Broker Status Polling
- [x] Upstox and Fyers statuses are fetched on component mount
- [x] Statuses are polled every 60 seconds while the market is open
- [x] Polling interval is cleared on unmount

## Market Ticker Toggle
- [x] Market Ticker label is displayed
- [x] Helper text about live indices is shown
- [x] Toggle switch is rendered
- [x] Toggle is unchecked by default
- [x] Switching toggle on calls setShowMarketTicker(true)
- [x] Switching toggle off calls setShowMarketTicker(false)

## Utility: formatExpiresIn
- [x] Formats hours and minutes correctly (e.g., 12.5 → "12h 30m")
- [x] Formats only minutes when less than 1 hour (e.g., 0.5 → "30m")
- [x] Returns empty string for null input
- [x] Handles zero minutes (0.0 → "0m")
