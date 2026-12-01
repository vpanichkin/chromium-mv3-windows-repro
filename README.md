# MV3 worker callback latency on Windows

Compare two ways a content script wakes a stopped Manifest V3 service worker. The one-shot fixture calls `runtime.sendMessage` and measures entry into `runtime.onMessage`. The port fixture calls `runtime.connect`, immediately posts a ping, and measures entry into `runtime.onConnect` and delivery to `Port.onMessage`.

## Run on Windows

Use an interactive Windows desktop with Node.js 22+ and Chrome for Testing, Chromium, or a Chrome build that supports the DevTools `Extensions.loadUnpacked` command. No npm dependencies are required. Open PowerShell in this directory.

```powershell
.\Run-Repro.ps1 -Chrome 'C:\path\to\chrome.exe' -Pairs 1 -Load 0 -SkipControl
.\Run-Repro.ps1 -Chrome 'C:\path\to\chrome.exe' -Pairs 3
```

The first command checks that both fixtures can connect and reply without added CPU load. The second runs the loaded comparison. By default it uses one normal-priority CPU burner per logical processor and randomizes the four loaded conditions within each block. The first block also runs a low-priority burner control for each API. CPU utilization can still be high in the control.

Use `-Mode Both|OneShot|Port` to select the API. `-RunningBoost Compare|Default|Off|On` selects an explicit off/on comparison, browser defaults, or one override. Use `-StartupBoost Default|Off|On` to control the startup boost separately. The overrides set the Chromium features `ExtensionServiceWorkerVoter` and `ServiceWorkerForegroundOnExtensionStartup`. The runner verifies the launch flags. A newer build can rename a feature or change its implementation, so flag presence alone cannot establish that the build honored the override.

Use `-Node` to select a Node executable, `-Load` to select the number of burners, and `-DeadlineSeconds` / `-GraceSeconds` to change the reply window. Use `-SkipControl` to omit the low-priority arms. If a browser cannot load the unpacked fixture or its service worker controls have changed, a setup error is recorded in the JSONL.

## Read the results

The runner uses a fresh browser profile per trial, warms the fixture, and verifies that the worker is stopped before triggering the timed request. The local HTTP and DevTools endpoints bind to loopback. The timed interval makes no DevTools calls.

PowerShell prints the path to the JSONL, which records browser version, Windows build, Node version and architecture, logical CPU count, flags, and outcomes. Compare the same mode and load across boost settings.

| Field | Interval in milliseconds |
|---|---|
| `evaluationAfterSendMs` | Request or connect call to first worker JavaScript |
| `registrationToFirstCallbackMs` | Listener registration to `onMessage` or `onConnect` entry |
| `connectToPortMessageMs` | `onConnect` entry to first `Port.onMessage` entry |
| `replyIssuedToPageMs` | Worker issuing its reply to the tab receiving it |
| `messageToReplyMs` | Request or connect call to the tab receiving the reply |

A worker returns its timing marks with the reply. A missing reply leaves those phases unobserved. Keep setup errors, transport errors, and late replies with the data.

## Reference results

See [evidence](evidence/README.md) for the loaded ranges, raw matched timings, filtered Chrome traces, and a physical Windows scheduler summary. The bundled runner collects timing results. The trace files are reference captures from separate experiments.
