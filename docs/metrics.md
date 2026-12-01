# Local dashboard metrics

Scrape the API port and gateway port at `/metrics` from loopback. Use the API endpoint for durable counters and the gateway endpoint for live socket and GPS counters.

| Panel | Prometheus expression |
| --- | --- |
| Match decision p95 | `histogram_quantile(0.95, sum by (le) (rate(edltp_match_decision_seconds_bucket{job="api"}[5m])))` |
| Offers, declines, and timeouts | `rate(edltp_offers_total{job="api"}[5m])`, `rate(edltp_declines_total{job="api"}[5m])`, `rate(edltp_timeouts_total{job="api"}[5m])` |
| Unpublished event lag | `max(edltp_outbox_lag_seconds{job="api"})` |
| Connected sockets | `sum(edltp_websocket_connections{job="gateway"})` |
| Accepted location frames per second | `sum(rate(edltp_locations_ingested_total{job="gateway"}[1m]))` |

The API histogram observes the first offer for each incident. The load report includes unmatched decisions separately in its decision timeline. Development reset clears durable counters. Gateway restart clears its local counters.
