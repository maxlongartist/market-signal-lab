# Market Signal Lab

A browser-based research toolkit for comparing market signals across Vest, Lighter Core and Robinhood Chain. The strategy layer is shared. Each venue has its own market data adapter and browser storage.

## Where to start

- [Strategy engine](extension/src/strategy) combines market structure, session context, volume profiles and cross-asset divergence. [Strategy tests](tests/v2-strategies.test.js) show the expected behavior on constructed bars.
- [Shadow trading tests](tests/shadow-trader.test.js) exercise simulated trade tracking. A simulated fill does not establish executable performance.
- [Lighter adapters](lighter) translate venue data for the shared engine. The [build script](scripts/build-lighter.js) creates separate extension directories for each network.
- [Trader Confluence](trader-confluence) screens public Hyperliquid accounts and checks for offsetting exposure. The [screening tests](tests/confluence-screen.test.js) cover ranking, hedges, refresh failures and rate limits. An empty seed replaces the private research watchlist. A fresh scan is needed to populate the display.

## Reproduce locally

With Node.js 22 and npm, run the following from the repository root. No package installation is required.

```sh
npm test
npm run build:lighter
```

The test command builds the Vest bundles under extension/dist. The second command produces ports/lighter-core and ports/lighter-robinhood. Trader Confluence is a separate Manifest V3 extension.

## Limits and privacy

Tests use fixtures. They do not verify current exchange layouts, returns, execution quality or complete visibility into wallet hedges. Browser extensions can read the pages listed in their manifests. Review permissions and network endpoints before loading them in a separate browser profile. Live scans send market and public wallet queries to external services.
