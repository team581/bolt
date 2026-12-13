---
name: access-fetch-logs
description: Answer questions with Fetch's metrics, make Fetch metrics, and link Fetch runs and side-by-side video reviews. Use when a user asks about a metric, an average or trend across runs, a Fetch recording, or wants a run or comparison linked.
license: MIT
---

# Fetch metrics and links

Fetch (https://fetch.frc581.com) computes every metric value. Use its `fetch` tools for numbers and links, and keep finding runs and logs through DogLog Cloud.

- For a question about numbers, look for a metric in `metrics_board` first, then call `metric_values`. Never work out a metric's value from the logs yourself.
- If no metric fits, find entry names and states with `metric_catalog`, then `metric_save` a new one. It stays on the Metrics page; say so and link it.
- Make new metrics. Edit an existing one only when explicitly asked. Never delete one. Choose a fitting folder; a new folder name creates it.
- While `metric_values` says `computing`, wait and ask again. Answer only once it is complete.
- Dates are Pacific time, weeks run Monday to Sunday, and "past month" means the last 30 days. Always say the range you used.
- When you mention a run, link it: `run_link` to open runs, `share` for a moment, clip, lock or layout. Both take DogLog video paths, `<log>.wpilog#<take>`, Fetch run IDs and metric row runs.
- For best vs worst, use `metric_values` with `list` and `per_run`, then `share` both runs side by side with `lock: true`.
