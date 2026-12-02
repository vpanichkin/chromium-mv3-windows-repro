# Reference results

## Physical Windows x64 confirmation on Chrome 158.0.8127.108

[Per-trial port timings](native-x64-port-chrome-158-0-8127-108.csv) record three timing-only trials per boost setting on Windows build 26100.9974. Each started with a stopped worker and used 22 normal-priority CPU burners. The startup boost stayed at its default. Registration to onConnect took 1.40–6.22 s with the running-worker boost forced off and 1.4–2.0 ms with it forced on.

## Physical Windows x64, cold port connection

[Per-trial port timings and priority changes](native-x64-port-timings.csv) cover 11 trials on Chrome `158.0.8127.88` and Windows 11 25H2 build `26200.8457`. The test kept the startup boost at its default and forced the broad running-worker boost off or on. Nine trials have Chrome traces. The other two captured timings only.

The trace-derived columns use one renderer per trial, matched by its child process ID to the worker’s JavaScript timing marks. The `on_started_to_*` columns are milliseconds relative to Chrome’s `EmbeddedWorkerInstance::OnStarted` event. A blank priority-restoration value in a traced row means the trace showed no foreground restoration before `onConnect`. Timing-only rows have blank trace-derived fields.

CPU busy percentages and phase durations are included. The CSV omits machine identifiers, absolute timestamps, paths, and raw trace metadata. The Windows Ready-state measurements below come from the separate one-shot scheduler analysis.

## Matched Windows VM comparison

Chrome 158.0.8127.89, Windows ARM64 build 26300.9974, Node.js 24.16.0, four vCPUs. The startup boost stayed at the browser default. We ran three trials per loaded condition with four normal-priority CPU burners, plus one low-priority burner control per API. The VM reported 100% CPU busy during loaded trials. All 14 trials replied.

| API | Registration to callback, running boost forced off | Registration to callback, running boost forced on |
|---|---:|---:|
| One-shot `runtime.onMessage` | 10.60–13.03 s | 1.4–1.7 ms |
| Port `runtime.onConnect` | 10.55–11.78 s | 1.0–1.3 ms |

In all loaded port trials, the first queued message ran within 0.9 ms of `onConnect` entry. With the boost on, reaching first worker JavaScript still took 10.74–19.09 seconds across the two APIs. The two low-priority controls completed their round trips in 47.5–48.7 ms.

[Per-trial CSV](windows-vm-timings.csv) and [original JSONL](windows-vm-trials.jsonl). In those captures, `stock` means forced off, `boost` means forced on, and `idle` means low-priority burner control. The historical field `registrationToConnectMs` measures registration to the first callback in either mode and is named `registrationToFirstCallbackMs` in the packaged runner. The one-shot fixture previously supported optional asynchronous steps. The reference run used zero steps.

## Separate one-shot trace evidence

[Boost-off Chrome trace](original-stock.json) and [boost-on Chrome trace](original-boost.json) come from an earlier Windows ARM64 VM pair on Chrome 158.0.8127.89. Timestamps are microseconds relative to the ping. The files retain the synthetic timing marks and selected Chrome events. They are separate from the matched run above.

The [physical Windows x64 scheduler summary](native-x64-scheduler-summary.csv) reports thread-state durations in three traced one-shot trials on Chrome 158.0.8127.88, Windows 11 25H2 build 26200.8457. The machine had 22 logical processors and ran 22 normal-priority CPU burners (90.5–94.4% measured CPU busy). The startup boost stayed at its default and the running-worker boost was forced off. Chrome recorded `OnStarted` within 0.2–3.9 ms of listener registration. The worker thread spent 2.70–5.85 seconds Ready and waiting for CPU time, at least 85% of each registration-to-callback interval. In the corresponding three boost-on traced trials, the entire callback interval was 2.19–10.21 ms.

These scheduler measurements cover the one-shot fixture. The physical Windows port results report Chrome’s priority changes and callback timings.
