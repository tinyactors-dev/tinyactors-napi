# @tinyactors/node and @tinyactors/wasm 0.6.0

### Summary

This release adds optional duration histogram metrics to host telemetry configuration, refreshes the published memory tables from `ta-bench`, and removes the noisy wall-clock scaling gate from the test pass.

`TelemetryConfig` gains `spanMetrics` (default false) so `ta_host_metrics` calls `ta_otlp_add_span_metrics` when enabled and skips about 41 KB for the duration histogram table per encoder when disabled, alongside expanded fuel-gauge OTLP metric series (`8d4db3f`).

The capacity guide and memory example tables now carry the 2026-12-04 `ta-bench` sweeps across 10,000 to 2,000,000 actors on both datamodels under Node 22.23.5 and Bun 1.4.1, including the 6 GiB QuickJS run at 1M and 2M actors (1698 B per actor after an event at 1M on Node and 1706 B on Bun) (`3d3d205`, `6c5f2a3`, `3e0fffe`, `9a58fda`). The wall-clock timing gate leaves the test pass while `tools/scale.mjs` stays as a benchmark report (`35ed657`).

### Upgrading

- `TelemetryConfig` (`8d4db3f`): gains optional `spanMetrics` (boolean, default false). Additive change; existing callers need no changes unless enabling duration histogram metrics from `ta_otlp_add_span_metrics`.

### API changes

**Changed**

- export `TelemetryConfig`

### Changes

**Added**

- expose fuel-gauge OTLP metrics and wire spanMetrics (8d4db3f)

<details>
<summary>Internal (5)</summary>

- the 6 GiB quickjs run's CSV the memory README links (9a58fda)
- quickjs's rows at 1M and 2M actors with its heap at 6 GiB (3e0fffe)
- the timing gate leaves mise run test; core's instruction counts answer whether work grows (35ed657)
- memory numbers from ta-bench, 2026-12-04 (6c5f2a3)
- the memory sweep on ta-bench, 10,000 to 2,000,000 actors (3d3d205)

</details>
