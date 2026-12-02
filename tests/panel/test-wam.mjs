// Tests how a Web Audio Module made by `cmaj generate --target=wam` receives MIDI and parameter
// automation from its host.
//
// It generates the WAM for web_audio/WamProbe (whose output reports what it gets) with the cmaj
// binary under test, loads it in headless Chrome with web_audio/wam-host.html, a minimal WAM
// host, and sends it notes and automation with scheduleEvents(), as a WAM host does. These have
// to arrive on time, and notes once each, when it's rendered offline as well as when it's
// playing, and the patch connection's listeners have to hear about them, as they do for changes
// from anywhere else. See README.md for the details.
//
// Usage: node cmajor/tests/panel/test-wam.mjs
//
// The cmaj binary is CMAJ_BINARY, or else the one in the usual build folder (see
// harness/cmaj-binary.mjs), and CHROME_PATH chooses the browser.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./harness/serve.mjs";
import { openChrome } from "./harness/cdp.mjs";
import { requireCmaj } from "./harness/cmaj-binary.mjs";
import { TestResults } from "./harness/patch-gui.mjs";

const webAudioFolder = join (dirname (fileURLToPath (import.meta.url)), "web_audio");
const sampleRate = 44100, blockSize = 128;

const outputFolder = mkdtempSync (join (tmpdir(), "cmaj-wam-test-"));
process.on ("exit", () => rmSync (outputFolder, { recursive: true, force: true }));

execFileSync (requireCmaj(), ["generate", "--target=wam", `--output=${join (outputFolder, "WamProbe")}`,
                              join (webAudioFolder, "WamProbe/WamProbe.cmajorpatch")], { stdio: "inherit" });

const server = await startServer (0, { mounts: { "/wam/": outputFolder, "/test/": webAudioFolder } });
const page = await openChrome ({ port: 9341 });
const t = new TestResults ("WAM");

try
{
    await page.navigate (`${server.url}/test/wam-host.html`);

    if (! t.check (await page.waitFor ("window.ready"), "the test page loads: " + page.problems.join ("; ")))
        throw new Error ("the page didn't load");

    await testOfflineRendering();
    await testRealtime();
    await testFallback();

    t.check (page.problems.length === 0, "no errors in the page: " + (page.problems.join ("; ") || "none"));
}
catch (e)
{
    t.fail ("the test threw: " + (e?.stack ?? e));
}
finally
{
    server.close();
    await page.close();
}

console.log ("\n" + t.summary());
process.exitCode = t.ok ? 0 : 1;

//==============================================================================
// With an OfflineAudioContext, the main thread's event loop doesn't get a turn between the render
// quanta, so notes and parameter changes can only arrive while it's rendering if they go to the
// patch on the audio thread. Two of the notes are only 8 frames apart, in the same block, and one
// is on a block boundary. The automation ramps the level up and down, then jumps.
async function testOfflineRendering()
{
    const notes = [{ time: 0.1, note: 60 }, { time: 0.25, note: 62 }, { time: 0.25018, note: 64 },
                   { time: 256 * blockSize / sampleRate, note: 65 }, { time: 0.9, note: 67 }];

    const automation = [{ time: 0.2, value: 90 }, { time: 0.4, value: 15 }, { time: 0.6, value: 15 }, { time: 0.6, value: 110 }];

    for (let run = 1; run <= 5; ++run)
    {
        const result = await page.evaluate (`renderOffline (${JSON.stringify (notes)}, ${JSON.stringify (automation)})`);
        const prefix = `offline (render ${run}): `;

        t.check (result.noteOnCount === notes.length,
                 prefix + `the patch gets each of the ${notes.length} notes once: it got ${result.noteOnCount} note-ons`);

        t.check (result.lastNote === notes[notes.length - 1].note,
                 prefix + `the last note it gets is ${notes[notes.length - 1].note}: it was ${result.lastNote}`);

        // (whichever of the WAM's processor and the patch's runs first in a block, which varies)
        const timing = notes.map ((n, i) => ({ due: Math.round (n.time * sampleRate), arrived: result.noteOnFrames[i] }));

        t.check (timing.every (({ due, arrived }) => arrived === due),
                 prefix + `each note arrives on the frame it's due: ${timing.map (({ due, arrived }) => `${due} -> ${arrived ?? "never"}`).join (", ")}`);

        t.check (result.wrongAudioFrames.length === 0,
                 prefix + `the audio passes through untouched: ${result.wrongAudioFrames.length ? "wrong on frames " + result.wrongAudioFrames.join (", ") : "it does"}`);

        t.check (result.numWrongLevels === 0,
                 prefix + `the level parameter follows the automation, with the value from the end of the previous block: `
                   + (result.numWrongLevels ? `${result.numWrongLevels} frames wrong, e.g. ${result.wrongLevels.join ("; ")}` : `it does, ending at ${result.finalLevel}`));
    }
}

//==============================================================================
async function testRealtime()
{
    const notes = [{ time: 0, note: 60 }, { time: 0.05, note: 64 }, { time: 0.1, note: 67 }];
    const automation = [{ time: 0.05, value: 77 }];
    const result = await page.evaluate (`playRealtime (${JSON.stringify (notes)}, ${JSON.stringify (automation)})`);

    t.check (result.isConnectedToWamProcessor === true, "realtime: the worklet takes the MIDI and parameters from the WAM's processor, on the audio thread");

    t.check (result.noteOnCount === notes.length,
             `realtime: the patch gets each of the ${notes.length} notes once: it got ${result.noteOnCount} note-ons`);

    const noteOnsHeard = result.heardByListeners.filter (m => (m >> 16) === 0x90).map (m => (m >> 8) & 0x7f);

    t.check (JSON.stringify (noteOnsHeard) === JSON.stringify (notes.map (n => n.note)),
             `realtime: the patch connection's listeners on the MIDI input hear the notes: ${JSON.stringify (noteOnsHeard)}`);

    t.check (result.level === 77, `realtime: the automation sets the level parameter to 77: it's ${result.level}`);

    t.check (result.levelsHeard[result.levelsHeard.length - 1] === 77,
             `realtime: the patch connection's parameter listeners hear the level change, ending at 77: they heard ${result.levelsHeard.length} values, the last ${result.levelsHeard[result.levelsHeard.length - 1]}`);

    t.check (result.messagesForRemovedListener === 0,
             `realtime: the worklet sends nothing to an endpoint listener that's been removed: it sent ${result.messagesForRemovedListener} messages`);
}

//==============================================================================
// When the wrapper can't take the MIDI and parameters from the WAM's processor on the audio
// thread, because something else has claimed its event handler, it has to fall back to
// forwarding them from the main thread, which works while it's playing in real time.
async function testFallback()
{
    t.check (await page.evaluate ("connectToMissingWamProcessor()") === false,
             "connectToWamProcessor() says it couldn't connect to a WAM processor that doesn't exist");

    const notes = [{ time: 0, note: 60 }, { time: 0.05, note: 64 }];
    const automation = [{ time: 0.05, value: 77 }];
    const result = await page.evaluate (`playRealtime (${JSON.stringify (notes)}, ${JSON.stringify (automation)}, { takeEventHandler: true })`);

    t.check (result.isConnectedToWamProcessor === false, "fallback: the worklet can't connect to a WAM processor whose event handler is taken");

    t.check (result.noteOnCount === notes.length,
             `fallback: the patch still gets each of the ${notes.length} notes once: it got ${result.noteOnCount} note-ons`);

    t.check (result.level === 77, `fallback: the automation still sets the level parameter to 77: it's ${result.level}`);
}
