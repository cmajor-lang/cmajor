// Tests for the ModelledAmp patch's GUI (cmajor/examples/patches/ModelledAmp/ui), run by
// test-patch-guis.mjs after the checks that every patch GUI gets. See README.md for how these work.
//
// The GUI starts with the patch's initial parameter values (gain 0 dB, tone controls at 5,
// reverb 0, master 0 dB, the Full model): if those change, so must these.

import { join } from "node:path";
import { sleep } from "../harness/patch-gui.mjs";

const screenshots = process.env.PANEL_TEST_SCREENSHOTS;
const size = { width: 900, height: 340 };

export default async function testModelledAmp (guis, name, t)
{
    await testDragging (guis, name, t);
    await testWheelAndKeys (guis, name, t);
    await testPowerSwitch (guis, name, t);
    await testModelSwitch (guis, name, t);

    const page = await guis.open (name, { width: size.width / 2, height: size.height / 2 });
    t.check ((await page.getErrors()).length === 0, "no errors at half size");
}

//==============================================================================
const rotationOf = (page, id) => page.inView (`this.shadowRoot.querySelector ("#knob-${id} .knob-numbers").getAttribute ("transform")`);
// The angles, in whole degrees from 0 to 359, that the knob's knurl and cap are turned to
const centreAnglesOf = (page, id) => page.inView (`[...this.shadowRoot.querySelectorAll ("#knob-${id} .knob-turning")].map (e =>
{
    const m = new DOMMatrix (getComputedStyle (e).transform);
    return (Math.round (Math.atan2 (m.b, m.a) * 180 / Math.PI) + 360) % 360;
})`);

const labelOf = (page, id) => page.inView (`this.shadowRoot.getElementById ("label-${id}").textContent`);
const valuesSent = (sent, id) => sent.filter (m => m.type === "send_value" && m.id === id).map (m => m.value);

async function testDragging (guis, name, t)
{
    const page = await guis.open (name, size);
    t.check (await rotationOf (page, "reverb") === "rotate(0)", "the reverb knob starts at 0 (its init value)");
    t.check (await rotationOf (page, "gain") === "rotate(150)", "the gain knob starts at 5 (0 dB)");
    t.check (JSON.stringify (await centreAnglesOf (page, "gain")) === "[150,150]", "the gain knob's knurl and cap start at 5 too");
    t.check (await labelOf (page, "gain") === "GAIN", "the gain knob's label is GAIN");

    const r = await page.rectOf ("#knob-gain");
    await page.clearSent();
    await page.drag (r.x, r.y, r.x, r.y - 50);
    await sleep (100);
    const sent = await page.getSent();
    const values = valuesSent (sent, "gain");
    const last = values[values.length - 1];

    t.check (values.length > 0 && Math.abs (last - 10) < 0.5, `dragging up 50 pixels turns the gain up by a quarter of its range (sent ${last})`);
    t.check (sent[0]?.type === "send_gesture_start" && sent[sent.length - 1]?.type === "send_gesture_end", "the drag is one gesture");
    t.check (await rotationOf (page, "gain") === `rotate(${(last + 20) / 40 * 300})`, "the knob turns to the value");
    const centre = await centreAnglesOf (page, "gain");
    t.check (centre.length === 2 && centre.every (a => a === Math.round ((last + 20) / 40 * 300)),
             `the knob's knurl and cap turn with its skirt (${centre})`);
    t.check (await labelOf (page, "gain") === "GAIN", "after a drag that ends outside the knob, its label goes back");

    await page.mouse ("mouseMoved", r.x, r.y);
    await sleep (50);
    t.check (await labelOf (page, "gain") === "+10.0 dB", "while the mouse is over the knob, its label shows the value");

    await page.mouse ("mouseMoved", size.width / 2, size.height - 40);
    await sleep (50);
    t.check (await labelOf (page, "gain") === "GAIN", "the label goes back when the mouse leaves");

    await page.clearSent();
    await page.mouse ("mouseMoved", r.x, r.y);
    await page.mouse ("mousePressed", r.x, r.y, { buttons: 1, clickCount: 1 });
    await page.mouse ("mouseReleased", r.x, r.y, { clickCount: 1 });
    await page.mouse ("mousePressed", r.x, r.y, { buttons: 1, clickCount: 2 });
    await page.mouse ("mouseReleased", r.x, r.y, { clickCount: 2 });
    await sleep (100);
    const reset = valuesSent (await page.getSent(), "gain");
    t.check (reset[reset.length - 1] === 0, "double-clicking resets the gain to 0 dB");
}

async function testWheelAndKeys (guis, name, t)
{
    const page = await guis.open (name, size);
    const r = await page.rectOf ("#knob-treble");
    await page.clearSent();
    await page.mouse ("mouseMoved", r.x, r.y);
    await page.send ("Input.dispatchMouseEvent", { type: "mouseWheel", x: r.x, y: r.y, deltaX: 0, deltaY: -100 });
    await sleep (100);
    const sent = await page.getSent();
    t.check (Math.abs (valuesSent (sent, "treble").pop() - 5.1) < 1e-6, "scrolling up nudges the treble up by 1% of its range");
    t.check (sent.filter (m => m.type === "send_gesture_start").length === sent.filter (m => m.type === "send_gesture_end").length,
             "the scroll's gestures are balanced");

    await page.click (r.x, r.y);
    await page.clearSent();
    await page.key ("ArrowDown");
    await page.key ("End");
    await sleep (100);
    const keyed = valuesSent (await page.getSent(), "treble");
    t.check (keyed.length === 2 && keyed[1] === 10, `the arrow keys and End move the focused knob (sent ${keyed})`);

    if (screenshots)
        await page.screenshot (join (screenshots, "gui-ModelledAmp-focused.png"));
}

async function testPowerSwitch (guis, name, t)
{
    const page = await guis.open (name, size);
    const isLit = () => page.inView (`! this.shadowRoot.getElementById ("power").classList.contains ("off")`);
    t.check (await isLit(), "the pilot light starts lit (not bypassed)");
    t.check (await page.inView (`this.shadowRoot.querySelector ("#power + .label").textContent`) === "POWER", "the light's label is POWER");

    const r = await page.rectOf ("#power");
    await page.clearSent();
    await page.click (r.x, r.y);
    await sleep (100);
    let sent = await page.getSent();
    t.check (JSON.stringify (valuesSent (sent, "bypass")) === "[true]", "clicking the light bypasses the amp");
    t.check (JSON.stringify (sent.map (m => m.type)) === `["send_gesture_start","send_value","send_gesture_end"]`, "the click is one gesture");
    t.check (! await isLit(), "the light goes out when bypassed");

    if (screenshots)
        await page.screenshot (join (screenshots, "gui-ModelledAmp-bypassed.png"));

    await page.clearSent();
    await page.click (r.x, r.y);
    await sleep (100);
    t.check (JSON.stringify (valuesSent (await page.getSent(), "bypass")) === "[false]" && await isLit(), "clicking it again turns the amp back on");

    await page.clearSent();
    await page.key (" ", "Space");
    await sleep (100);
    t.check (JSON.stringify (valuesSent (await page.getSent(), "bypass")) === "[true]" && ! await isLit(), "Space toggles the focused light");
}

async function testModelSwitch (guis, name, t)
{
    const page = await guis.open (name, { ...size, deviceScaleFactor: 2 });
    const isFull = () => page.inView (`! this.shadowRoot.getElementById ("model-switch").classList.contains ("lite")`);
    const leverAngle = () => page.inView (`new DOMMatrix (getComputedStyle (this.shadowRoot.querySelector ("#model-switch .lever")).transform).d`);
    t.check (await isFull(), "the model switch starts at FULL");
    t.check (await page.inView (`this.shadowRoot.getElementById ("model-switch").getAttribute ("aria-checked")`) === "true", "it's checked when FULL");

    const r = await page.rectOf ("#model-switch");
    const master = await page.rectOf ("#knob-master");
    const power = await page.rectOf ("#power");
    t.check (master.x < r.x && r.x < power.x, "it's between the MASTER knob and the POWER light");

    await page.clearSent();
    await page.click (r.x, r.y);
    await sleep (300);
    let sent = await page.getSent();
    t.check (JSON.stringify (valuesSent (sent, "modelSize")) === "[0]", "clicking it switches to the Lite model");
    t.check (JSON.stringify (sent.map (m => m.type)) === `["send_gesture_start","send_value","send_gesture_end"]`, "the click is one gesture");
    t.check (! await isFull() && await leverAngle() === -1, "the lever flips down");

    if (screenshots)
        await page.screenshot (join (screenshots, "gui-ModelledAmp-lite.png"));

    await page.clearSent();
    await page.click (r.x, r.y);
    await sleep (300);
    t.check (JSON.stringify (valuesSent (await page.getSent(), "modelSize")) === "[1]" && await isFull(), "clicking it again switches back to Full");

    await page.clearSent();
    await page.key (" ", "Space");
    await sleep (100);
    t.check (JSON.stringify (valuesSent (await page.getSent(), "modelSize")) === "[0]" && ! await isFull(), "Space toggles the focused switch");
}
