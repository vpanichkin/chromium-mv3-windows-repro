# Delayed MV3 service worker callbacks on Windows

Grammarly’s content script opens a port to its Manifest V3 service worker during initialization. Under heavy CPU load on Windows, Chrome can take seconds to enter the worker’s `runtime.onConnect` callback even after the worker has run JavaScript and registered its listener. Until the callback runs, the content script’s queued request cannot reach the worker over that port.

We reproduced the cold connection delay on physical Windows x64. Chrome marked the worker’s renderer as backgrounded immediately after `OnStarted`, while the cold connection callback was still pending. The broad running-worker boost served as a positive control for the priority change.

## What the extension does

The runner warms the fixture and verifies that the worker is stopped before each timed request. The content script lives in a local test tab. In one-shot mode it sends a ping and waits for a reply. In port mode it opens a connection and immediately queues a ping. In both modes the worker registers its first listener synchronously and replies as soon as it handles the ping.

```mermaid
sequenceDiagram
    participant Tab as Test tab content script
    participant Chrome
    participant SW as Extension service worker

    Note over Chrome,SW: Worker is stopped before the timed request
    alt One-shot message
        Tab->>Chrome: T0 · runtime.sendMessage(ping)
        Chrome->>SW: Request worker startup
        Note right of SW: T1 · First worker JavaScript
        Note right of SW: T2 · Register runtime.onMessage
        Chrome->>SW: T3 · Enter runtime.onMessage
        SW->>Chrome: sendResponse(pong)
    else Port connection
        Tab->>Chrome: T0 · runtime.connect()
        Chrome->>SW: Request worker startup
        Tab->>Chrome: Queue ping with port.postMessage()
        Note right of SW: T1 · First worker JavaScript
        Note right of SW: T2 · Register runtime.onConnect
        Chrome->>SW: T3 · Enter runtime.onConnect
        Note right of SW: Register Port.onMessage
        Chrome->>SW: Deliver queued ping to Port.onMessage
        SW->>Chrome: port.postMessage(pong)
    end
    Chrome-->>Tab: T4 · Content script receives pong
```

**T2 → T3 is the gap this report asks Chromium to investigate.** **T0 → T1** measures worker wake-up. **T0 → T4** measures the full round trip, including delivery of the reply back to the tab.

## Results

### Physical Windows x64, cold port connection

We ran Chrome `158.0.8127.88` on Windows 11 25H2 build `26200.8457`. Each setting had three traced trials with 22 normal-priority CPU burners and 91.0–94.7% measured CPU usage across the six trials. The startup boost stayed at the browser default.

| Measured interval | Running-worker boost forced off | Running-worker boost forced on |
|---|---:|---:|
| `OnStarted` → renderer marked backgrounded | 17–19 µs | 13–18 µs |
| `OnStarted` → foreground priority restored | No restoration before `onConnect` | 0.90–1.05 ms |
| Listener registration → `onConnect` | 3.01–21.54 s | 1.57–1.80 ms |
| `runtime.connect` → first port reply | 3.46–21.79 s | 0.37–0.64 s |

Chrome first marked the renderer as backgrounded in both settings. With the broad boost on, Chrome restored foreground priority before `onConnect` in all three trials. With it off, the renderer remained backgrounded throughout the callback wait. The timing-only pair also reproduced the callback gap, at **2.99 s off** and **1.5 ms on**. [Per-trial timings and priority changes](evidence/native-x64-port-timings.csv)

### Matched Windows VM, one-shot and port APIs

We interleaved both paths on Chrome `158.0.8127.89` in a Windows ARM64 VM (build `26300.9974`, four vCPUs). Each loaded condition used four normal-priority CPU burners, with reported CPU usage at 100%. The startup boost stayed at the browser default. Each loaded row summarizes three trials, and all trials replied.

| Messaging path | Running-worker boost | T0 → T1, first worker JS | T2 → T3, first callback | T0 → T4, round trip |
|---|---|---:|---:|---:|
| One-shot message | Forced off | 13.12–27.35 s | 10.60–13.03 s | 29.66–41.58 s |
| One-shot message | Forced on | 10.74–19.09 s | 1.4–1.7 ms | 10.75–19.09 s |
| Port connection | Forced off | 12.01–15.53 s | 10.55–11.78 s | 26.14–30.89 s |
| Port connection | Forced on | 14.34–14.35 s | 1.0–1.3 ms | 14.35 s |

In port mode, the queued ping reached `Port.onMessage` within **0.9 ms** of `onConnect` entry in every loaded trial. Both low-priority load controls completed their full round trips in **47.5–48.7 ms**. [Per-trial CSV](evidence/windows-vm-timings.csv)

### Physical Windows x64, one-shot scheduler traces

In a separate one-shot test, Chrome `158.0.8127.88` recorded `OnStarted` within **0.2–3.9 ms** of listener registration in three traced boost-off trials. The worker thread then spent **2.70–5.85 s** ready to run and waiting for CPU time, accounting for at least **85%** of the registration-to-callback interval in each trace. [Evidence notes and trace summaries](evidence/README.md)

## Request for Chromium

Could you test keeping startup priority through dispatch of the event that woke the worker? On physical Windows, we observed the renderer enter background priority after `OnStarted` and remain there while a cold `onConnect` was pending. A short-lived boost through that callback would let us test whether closing this interval is enough.

Please compare **listener registration → `onConnect` entry (T2 → T3)** and **`runtime.connect` → first port reply (T0 → T4)** before and after the change, with matched CPU load and the broad running-worker boost off. Record **wake-up (T0 → T1)** alongside both measurements and keep the one-shot path as a second check.

## Run on Windows

Use an interactive Windows desktop with Node.js 22+ and Chrome for Testing, Chromium, or a Chrome build that supports the DevTools `Extensions.loadUnpacked` command. The fixtures and runner require no npm dependencies. Open PowerShell in this directory.

**Smoke test both APIs without added CPU load**

```powershell
.\Run-Repro.ps1 -Chrome 'C:\path\to\chrome.exe' -Pairs 1 -Load 0 -SkipControl
```

**Repeat the loaded comparison**

```powershell
.\Run-Repro.ps1 -Chrome 'C:\path\to\chrome.exe' -Pairs 3
```

The runner uses one normal-priority CPU burner per logical processor by default. It randomizes the order of the four loaded conditions within each block and adds one low-priority burner control per API in the first block. The reference VM run used four burners. Add `-Load 4` explicitly to request that count on a machine with at least four logical processors.

| Option | What it controls |
|---|---|
| `-Chrome`, `-Node` | Select the Chrome and Node executables |
| `-Mode Both\|OneShot\|Port` | Select the messaging path |
| `-RunningBoost Compare\|Default\|Off\|On` | Compare forced off and on, use the browser default, or force one setting |
| `-StartupBoost Default\|Off\|On` | Control the startup boost independently |
| `-Pairs`, `-Load` | Set the number of blocks and CPU burners |
| `-DeadlineSeconds`, `-GraceSeconds` | Set the reply deadline and extra collection time |
| `-SkipControl` | Skip the low-priority burner controls |

The runner checks that Chrome received the requested flags for `ExtensionServiceWorkerVoter` and `ServiceWorkerForegroundOnExtensionStartup`. For newer builds, `-RunningBoost Default` measures browser defaults. Verify the feature names and behavior in your build before interpreting forced settings.

### Read the output

PowerShell prints the path to the JSONL results. Each run records the browser and Windows build, CPU count, flags, and outcome. Each trial uses a fresh browser profile, with the HTTP and DevTools endpoints bound to loopback. The harness makes no DevTools calls during the timing window.

| JSONL field | Interval in milliseconds |
|---|---|
| `evaluationAfterSendMs` | T0 → T1 |
| `registrationToFirstCallbackMs` | T2 → T3 |
| `connectToPortMessageMs` | `onConnect` entry → first `Port.onMessage` entry |
| `replyIssuedToPageMs` | Worker issues the reply → tab receives it |
| `messageToReplyMs` | T0 → T4 |

Worker timestamps arrive with the reply. A missing reply leaves those phases unobserved. The JSONL records setup and transport errors alongside successful and late replies. The bundled runner collects timings. The browser and scheduler traces in [evidence](evidence/README.md) come from separate experiments.
