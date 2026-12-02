# Patch panel, patch GUI and Web Audio tests

Tests for the patch panel: the browser UI in `modules/embedded_assets/files/panel_api` that `cmaj server` serves, and that the VS Code extension shows. Also tests for the custom GUIs of the example patches in `examples/patches` (see [patch_guis/README.md](patch_guis/README.md)), and for the Web Audio Modules that `cmaj generate --target=wam` makes (see [below](#the-web-audio-module-tests)). They drive headless Chrome over the DevTools protocol from Node, with no other dependencies (no npm install).

## Running them

```
$ node cmajor/tests/panel/run_panel_tests.mjs [--cmaj=<path to cmaj>] [--only=core,mock,save,graph,guis,wam]
```

This runs each suite in turn, prints a summary, and exits with 1 if any of them failed. It needs:

- **Node 22 or later** (the suites use Node's built-in `fetch` and `WebSocket`)
- **Google Chrome** (or Chromium), found in the usual place for the platform, or wherever `CHROME_PATH` points
- **a cmaj binary**, for the `graph`, `guis` and `wam` suites only: `--cmaj=<path>`, or `CMAJ_BINARY`, or else the first of `build/cmajor/tools/command/cmaj` and `build/cmajor/tools/command/Release/cmaj` in the repo that contains this `cmajor` folder

The suites:

| Suite | Script | What it checks | Needs |
|---|---|---|---|
| `core` | `test-core.mjs` | The modules in `panel_api/core` (runs `mock/core-tests.js` in the browser) | Chrome |
| `mock` | `test-panel-mock.mjs` | The whole panel, in a fake VS Code webview, against a mock session that replays recorded server data (`fixtures/`) | Chrome |
| `save` | `test-save-file.mjs` | Saving files: through the VS Code extension's handler, and as a browser download | Chrome (the extension handler checks are skipped if `tools/vscode/cmajor` isn't next to this `cmajor` folder, or set with `CMAJ_VSCODE_EXTENSION`) |
| `graph` | `test-graph-protocol.mjs` | The graph protocol of a real `cmaj server`: versions, caching, edits and build errors, for some example patches and `patches/GraphLinks` | Chrome isn't used; cmaj |
| `guis` | `test-patch-guis.mjs` | Every example patch's custom GUI, on its own, against the mock session with the endpoints a real `cmaj server` reports: basic checks for all of them, plus each patch's own tests in `patch_guis/` | Chrome and cmaj |
| `wam` | `test-wam.mjs` | How a Web Audio Module made by `cmaj generate --target=wam` gets MIDI and parameter automation from its host, offline and in real time (see [below](#the-web-audio-module-tests)) | Chrome and cmaj |

Each script can also be run on its own (`node cmajor/tests/panel/test-core.mjs`, etc.). `test-panel-mock.mjs` takes a fixture name (default `Tremolo`), and `test-patch-guis.mjs` takes `--only=<patch names>`. Both save screenshots as they go if `PANEL_TEST_SCREENSHOTS` names a folder.

The runner sets `CMAJ_SERVER_ARGS` to `--inputs=0` unless it's already set, so `cmaj server` never opens an audio input device: on macOS that can ask for microphone access, and some devices hang when opened for full-duplex use. The server still opens an audio output.

Nothing uses a fixed port: the mock servers pick free ones, and so does the harness for `cmaj server` (which can't pick its own). Temporary files go in the OS's temp folder.

## In CI

The macOS arm64 test job in `tools/ci/develop/Jenkinsfile` and `tools/ci/main/Jenkinsfile` (in the cmajor-dev repo) runs

```
node cmajor/tests/panel/run_panel_tests.mjs --cmaj=./cmaj
```

from its `test` folder, where the stashes lay out `cmajor/` like this repo (including `modules/embedded_assets/files` and `javascript/cmaj_api`, which the mock server serves, and `examples`, for the patch GUIs), with the extension's sources in `tools/vscode/cmajor/src`. The agent needs Node 22+ and Chrome.

## Layout

- `run_panel_tests.mjs` - the runner
- `test-*.mjs` - the suites
- `harness/cdp.mjs` - a minimal headless Chrome driver
- `harness/serve.mjs` - a server that lays files out the way `cmaj server` does, with the mock session in place of the websocket (run it on its own to try the panel in a browser: `node cmajor/tests/panel/harness/serve.mjs`, then open `http://127.0.0.1:51090/vscode.html?fixture=Tremolo`)
- `harness/cmaj-binary.mjs` - finding cmaj, and a free port for its server
- `harness/cmaj-server.mjs` - running a real `cmaj server` to load patches in, and making fixtures from what it reports
- `harness/patch-gui.mjs` - opening a patch's GUI on its own, for the patch GUI tests
- `mock/` - the mock session, the fake VS Code webview, the core tests' page, and `patch-view.html`, which shows one patch GUI the way a host does
- `patch_guis/` - the patch GUIs' own tests
- `fixtures/` - what a real server sent for some example patches, which the mock session replays
- `patches/` - patches made for these tests
- `web_audio/` - the Web Audio Module tests' WAM host page and probe patch
- `capture-fixtures.mjs` - re-records the fixtures

## The Web Audio Module tests

`test-wam.mjs` generates a Web Audio Module from `web_audio/WamProbe` with `cmaj generate --target=wam`, loads it into `web_audio/wam-host.html`, a minimal WAM host, and sends it notes and parameter automation with `scheduleEvents()`. The probe's output says which notes reached the patch and on which frame, and what its parameter's value was on every frame, and it copies its audio input, so the test checks:

- that with an `OfflineAudioContext`, every note arrives once, on the frame its `time` says, and the parameter follows the automation exactly (with the value from the end of the previous block, at the start of each block), whichever of the WAM's processors Chrome happens to run first, and the audio passes through untouched
- that in a running `AudioContext`, every note arrives once, the automation reaches the parameter, and the patch connection's listeners hear about both
- that the worklet stops sending messages to an endpoint listener once it's been removed
- that if the worklet can't connect to the WAM's ParamMgr processor (because something else has claimed its event handler), the wrapper falls back to forwarding MIDI and parameter changes from the main thread

A host that renders offline has to wait for the MIDI events it schedules to reach the audio thread before it calls `startRendering()` (the ParamMgr node posts them to its processor, and that message isn't handled until the render is over if it's still waiting when it starts), so the host page waits for a reply from the processor first. Automation doesn't need that: it's applied to the ParamMgr's AudioParams on the main thread.

## Re-recording the fixtures

When the server's messages change, re-record them with a real server:

```
$ node cmajor/tests/panel/capture-fixtures.mjs [patch.cmajorpatch ...]
```

With no arguments it records Pro54, Tremolo, SineSynth, MidiEcho and HelloWorld from `examples/patches` (TimelineTester is recorded by naming it). Paths inside this `cmajor` folder are written as `${CMAJOR_ROOT}/...`, which `harness/serve.mjs` fills in when it serves them, so the fixtures work wherever the repo is.
