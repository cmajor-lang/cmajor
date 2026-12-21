//
//     ,ad888ba,                              88
//    d8"'    "8b
//   d8            88,dba,,adba,   ,aPP8A.A8  88     (C)2026 Cmajor Software Ltd
//   Y8,           88    88    88  88     88  88
//    Y8a.   .a8P  88    88    88  88,   ,88  88     https://cmajor.dev
//     '"Y888Y"'   88    88    88  '"8bbP"Y8  88
//                                           ,88
//                                        888P"
//
//  This code may be used under either a GPLv3 or commercial
//  license: see LICENSE.md for more details.

// A 1960s-style amp head: black tolex, a brushed aluminium control strip, black
// knobs with numbered skirts that turn under a fixed index line, a chrome toggle
// switch that chooses the Full or Lite model, and a jewelled pilot light.

import { cmajorLogoInlineSvg } from "./logo.js";

const width = 900, height = 340;

// Each knob's parameter, with fallbacks used until the patch's status arrives
const knobs = [
    { endpointID: "gain",   label: "GAIN",   x: 178, min: -20, max: 20, init: 0, unit: "dB" },
    { endpointID: "treble", label: "TREBLE", x: 288, min: 0,   max: 10, init: 5 },
    { endpointID: "middle", label: "MIDDLE", x: 378, min: 0,   max: 10, init: 5 },
    { endpointID: "bass",   label: "BASS",   x: 468, min: 0,   max: 10, init: 5 },
    { endpointID: "reverb", label: "REVERB", x: 580, min: 0,   max: 10, init: 0 },
    { endpointID: "master", label: "MASTER", x: 680, min: -40, max: 12, init: 0, unit: "dB" },
];

const modelSwitchX = 758, powerX = 828;

const knobSize = 72;
const degreesPerNumber = 30;   // the skirt's numbers 0 to 10 span 300 degrees

class AmpHeadView extends HTMLElement
{
    constructor (patchConnection)
    {
        super();
        this.patchConnection = patchConnection;
        this.knobs = knobs.map (k => ({ ...k, value: k.init }));
        this.listeners = [];

        this.root = this.attachShadow ({ mode: "open" });
        this.root.innerHTML = getHTML();

        for (const knob of this.knobs)
            this.setUpKnob (knob);

        this.setUpPowerSwitch();
        this.setUpModelSwitch();

        this.statusListener = (status) => this.updateFromStatus (status);
    }

    connectedCallback()
    {
        this.patchConnection.addStatusListener (this.statusListener);
        this.patchConnection.requestStatusUpdate();

        for (const knob of this.knobs)
            this.listenToParameter (knob.endpointID, (value) => this.setKnobValue (knob, value));

        this.listenToParameter ("bypass", (value) => this.setBypassed (!! value));
        this.listenToParameter ("modelSize", (value) => this.setFullModel (value >= 0.5));
    }

    listenToParameter (endpointID, listener)
    {
        this.patchConnection.addParameterListener (endpointID, listener);
        this.listeners.push ([endpointID, listener]);
        this.patchConnection.requestParameterValue (endpointID);
    }

    disconnectedCallback()
    {
        for (const knob of this.knobs)
            knob.endGesture?.();

        this.patchConnection.removeStatusListener (this.statusListener);

        for (const [endpointID, listener] of this.listeners)
            this.patchConnection.removeParameterListener (endpointID, listener);

        this.listeners = [];
    }

    getScaleFactorLimits()
    {
        return { minScale: 0.5, maxScale: 2 };
    }

    updateFromStatus (status)
    {
        for (const knob of this.knobs)
        {
            const annotation = status?.details?.inputs?.find (e => e.endpointID === knob.endpointID)?.annotation;

            if (annotation)
            {
                knob.min  = annotation.min  ?? knob.min;
                knob.max  = annotation.max  ?? knob.max;
                knob.init = annotation.init ?? knob.init;
                knob.unit = annotation.unit ?? knob.unit;
                this.setKnobValue (knob, knob.value);
            }
        }
    }

    // Clicking the pilot light switches the amp off (bypasses it) and on again
    setUpPowerSwitch()
    {
        this.powerSwitch = this.root.getElementById ("power");
        this.setBypassed (false);

        this.setUpToggle (this.powerSwitch, () =>
        {
            this.setBypassed (! this.bypassed);
            this.sendParameterChange ("bypass", this.bypassed);
        });
    }

    setBypassed (bypassed)
    {
        this.bypassed = bypassed;
        this.powerSwitch.classList.toggle ("off", bypassed);
        this.powerSwitch.setAttribute ("aria-checked", ! bypassed);
    }

    // The toggle switch flips between the model's Full (up) and Lite (down) versions
    setUpModelSwitch()
    {
        this.modelSwitch = this.root.getElementById ("model-switch");
        this.setFullModel (true);

        this.setUpToggle (this.modelSwitch, () =>
        {
            this.setFullModel (! this.fullModel);
            this.sendParameterChange ("modelSize", this.fullModel ? 1 : 0);
        });
    }

    setFullModel (full)
    {
        this.fullModel = full;
        this.modelSwitch.classList.toggle ("lite", ! full);
        this.modelSwitch.setAttribute ("aria-checked", full);
    }

    sendParameterChange (endpointID, value)
    {
        this.patchConnection.sendParameterGestureStart (endpointID);
        this.patchConnection.sendEventOrValue (endpointID, value);
        this.patchConnection.sendParameterGestureEnd (endpointID);
    }

    // Makes an element toggle when it's clicked, or when it has the focus and Space or Enter is pressed
    setUpToggle (element, toggle)
    {
        element.addEventListener ("click", () =>
        {
            element.classList.remove ("keyboard-focus");
            toggle();
        });

        element.addEventListener ("keydown", (e) =>
        {
            if (e.key === " " || e.key === "Enter")
            {
                e.preventDefault();
                element.classList.add ("keyboard-focus");
                toggle();
            }
        });

        element.addEventListener ("keyup", (e) => { if (e.key === "Tab") element.classList.add ("keyboard-focus"); });
        element.addEventListener ("blur", () => element.classList.remove ("keyboard-focus"));
    }

    setUpKnob (knob)
    {
        const element = this.root.getElementById ("knob-" + knob.endpointID);
        knob.element = element;
        knob.numbers = element.querySelector (".knob-numbers");
        knob.labelElement = this.root.getElementById ("label-" + knob.endpointID);

        const send = (value) =>
        {
            value = Math.min (knob.max, Math.max (knob.min, value));
            this.setKnobValue (knob, value);
            this.patchConnection.sendEventOrValue (knob.endpointID, value);
        };

        let gestureActive = false;

        const beginGesture = () =>
        {
            if (! gestureActive)
            {
                gestureActive = true;
                this.patchConnection.sendParameterGestureStart (knob.endpointID);
            }
        };

        knob.endGesture = () =>
        {
            if (gestureActive)
            {
                gestureActive = false;
                this.patchConnection.sendParameterGestureEnd (knob.endpointID);
            }
        };

        const nudge = (fractionOfRange) =>
        {
            beginGesture();
            send (knob.value + fractionOfRange * (knob.max - knob.min));
            knob.endGesture();
        };

        let dragPointer, dragStartY, dragStartValue, hovering = false, keyboardFocus = false;

        const updateReadout = () => this.showValue (knob, hovering || keyboardFocus || dragPointer !== undefined);

        const setKeyboardFocus = (hasFocus) =>
        {
            keyboardFocus = hasFocus;
            element.classList.toggle ("keyboard-focus", hasFocus);
            updateReadout();
        };

        element.addEventListener ("pointerdown", (e) =>
        {
            if (dragPointer !== undefined || e.button !== 0)
                return;

            e.preventDefault();
            element.focus ({ focusVisible: false });
            setKeyboardFocus (false);
            element.setPointerCapture (e.pointerId);
            dragPointer = e.pointerId;
            dragStartY = e.clientY;
            dragStartValue = knob.value;
            beginGesture();
            updateReadout();
        });

        element.addEventListener ("pointermove", (e) =>
        {
            if (e.pointerId !== dragPointer)
                return;

            const pixelsForFullRange = e.shiftKey ? 800 : 200;
            send (dragStartValue + (dragStartY - e.clientY) / pixelsForFullRange * (knob.max - knob.min));
        });

        const endDrag = (e) =>
        {
            if (e.pointerId !== dragPointer)
                return;

            dragPointer = undefined;
            knob.endGesture();
            updateReadout();
        };

        element.addEventListener ("pointerup", endDrag);
        element.addEventListener ("pointercancel", endDrag);
        element.addEventListener ("lostpointercapture", endDrag);

        element.addEventListener ("dblclick", () =>
        {
            beginGesture();
            send (knob.init);
            knob.endGesture();
        });

        element.addEventListener ("wheel", (e) =>
        {
            e.preventDefault();
            nudge ((e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.002 : 0.01));
        }, { passive: false });

        element.addEventListener ("keydown", (e) =>
        {
            const steps = { ArrowUp: 0.01, ArrowRight: 0.01, ArrowDown: -0.01, ArrowLeft: -0.01, PageUp: 0.1, PageDown: -0.1 };

            if (e.key in steps)
                nudge (steps[e.key]);
            else if (e.key === "Home")
                nudge (-1);
            else if (e.key === "End")
                nudge (1);
            else
                return;

            e.preventDefault();
            setKeyboardFocus (true);
        });

        element.addEventListener ("pointerenter", () => { hovering = true; updateReadout(); });
        element.addEventListener ("pointerleave", () => { hovering = false; updateReadout(); });
        element.addEventListener ("keyup", (e) => { if (e.key === "Tab") setKeyboardFocus (true); });
        element.addEventListener ("blur", () => setKeyboardFocus (false));

        this.setKnobValue (knob, knob.value);
    }

    setKnobValue (knob, value)
    {
        if (typeof value !== "number" || ! isFinite (value))
            return;

        knob.value = value;
        const position = 10 * (value - knob.min) / (knob.max - knob.min);
        knob.numbers.setAttribute ("transform", `rotate(${position * degreesPerNumber})`);
        knob.element.style.setProperty ("--knob-angle", `${position * degreesPerNumber}deg`);

        const text = formatValue (knob);
        knob.element.setAttribute ("aria-valuenow", value);
        knob.element.setAttribute ("aria-valuetext", text);

        if (knob.showingValue)
            knob.labelElement.textContent = text;
    }

    showValue (knob, shouldShow)
    {
        knob.showingValue = shouldShow;
        knob.labelElement.textContent = shouldShow ? formatValue (knob) : knob.label;
        knob.labelElement.classList.toggle ("showing-value", shouldShow);
    }
}

function formatValue (knob)
{
    if (knob.unit === "dB")
        return (knob.value > 0.05 ? "+" : "") + knob.value.toFixed (1) + " dB";

    return knob.value.toFixed (1);
}

//==============================================================================
function getKnobHTML (knob)
{
    const r = knobSize / 2;
    let numbers = "";

    for (let n = 0; n <= 10; ++n)
        numbers += `<text transform="rotate(${-n * degreesPerNumber}) translate(0 ${-(r - 7.5)})">${n}</text>`;

    return `
<div class="tick" style="left: ${knob.x - 1}px"></div>
<div id="knob-${knob.endpointID}" class="knob" style="left: ${knob.x - r}px"
     role="slider" tabindex="0" aria-label="${knob.label}" aria-valuemin="${knob.min}" aria-valuemax="${knob.max}">
  <svg class="knob-skirt" viewBox="${-r} ${-r} ${knobSize} ${knobSize}">
    <circle r="${r - 0.5}" />
    <g class="knob-numbers">${numbers}</g>
  </svg>
  <div class="knob-skirt-shade"></div>
  <div class="knob-knurl"><div class="knob-turning"></div></div>
  <div class="knob-cap"><div class="knob-turning"></div></div>
</div>
<div id="label-${knob.endpointID}" class="label" style="left: ${knob.x - 50}px">${knob.label}</div>`;
}

// The toggle, centred on its pivot, with the lever pointing up
function getToggleSVG()
{
    const hexagon = [...Array (6).keys()].map (i => `${(11 * Math.cos ((i * 60 + 30) * Math.PI / 180)).toFixed (2)},${(11 * Math.sin ((i * 60 + 30) * Math.PI / 180)).toFixed (2)}`).join (" ");
    // Seen at an angle, the lever narrows into the bushing and widens to a rounded tip
    const leverShape = "M -1.6 1 L -6 -17 A 6 6 0 0 1 6 -17 L 1.6 1 Z";

    return `
<svg viewBox="-26 -28 52 56">
  <defs>
    <linearGradient id="toggle-plate" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fbfbf8" /><stop offset="0.45" stop-color="#a9aaa5" />
      <stop offset="0.6" stop-color="#e4e4e0" /><stop offset="1" stop-color="#6e6f6b" />
    </linearGradient>
    <linearGradient id="toggle-nut" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0" stop-color="#ffffff" /><stop offset="0.3" stop-color="#b4b5b0" />
      <stop offset="0.55" stop-color="#5c5d57" /><stop offset="0.8" stop-color="#cfd0cb" />
      <stop offset="1" stop-color="#6f706b" />
    </linearGradient>
    <linearGradient id="toggle-lever" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#55564f" /><stop offset="0.3" stop-color="#f4f4f1" />
      <stop offset="0.55" stop-color="#b3b4af" /><stop offset="1" stop-color="#4b4c48" />
    </linearGradient>
    <linearGradient id="toggle-lever-shade" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#000" stop-opacity="0.55" /><stop offset="0.45" stop-color="#000" stop-opacity="0" />
      <stop offset="1" stop-color="#fff" stop-opacity="0.2" />
    </linearGradient>
    <radialGradient id="toggle-bushing" cx="0.4" cy="0.35" r="0.7">
      <stop offset="0" stop-color="#ffffff" /><stop offset="0.5" stop-color="#a5a6a1" />
      <stop offset="1" stop-color="#55564f" />
    </radialGradient>
    <radialGradient id="toggle-hole" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#0b0b0b" /><stop offset="0.75" stop-color="#1c1c1c" />
      <stop offset="1" stop-color="#4a4a47" />
    </radialGradient>
    <filter id="toggle-blur" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="1.1" /></filter>
  </defs>
  <circle r="16" fill="rgba(0,0,0,0.35)" transform="translate(1.5 2.5)" filter="url(#toggle-blur)" />
  <circle r="15.5" fill="url(#toggle-plate)" stroke="rgba(0,0,0,0.55)" stroke-width="0.8" />
  <polygon points="${hexagon}" fill="url(#toggle-nut)" stroke="rgba(0,0,0,0.6)" stroke-width="0.7" />
  <circle r="6.4" fill="url(#toggle-bushing)" stroke="rgba(0,0,0,0.55)" stroke-width="0.6" />
  <circle r="5.2" fill="none" stroke="rgba(0,0,0,0.25)" stroke-width="0.5" />
  <circle r="3.5" fill="url(#toggle-hole)" />
  <path class="lever-shadow" d="${leverShape}" fill="#000" opacity="0.4" filter="url(#toggle-blur)" />
  <g class="lever">
    <path d="${leverShape}" fill="url(#toggle-lever)" stroke="rgba(0,0,0,0.35)" stroke-width="0.35" />
    <path d="${leverShape}" fill="url(#toggle-lever-shade)" />
    <path d="M -1.3 -3 L -3.6 -17" stroke="#fff" stroke-opacity="0.75" stroke-width="1" stroke-linecap="round" />
    <ellipse cx="-2.2" cy="-20.3" rx="1.8" ry="1" fill="#fff" fill-opacity="0.85" />
  </g>
</svg>`;
}

function svgDataURL (svg)
{
    return `url("data:image/svg+xml,${encodeURIComponent (svg)}")`;
}

// Fine mottled grain for the tolex
const tolexGrain = svgDataURL (`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160">
  <filter id="f"><feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves="3" stitchTiles="stitch"/>
  <feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.55 -0.2"/></filter>
  <rect width="160" height="160" filter="url(#f)"/></svg>`);

// Horizontal streaks for brushed aluminium
const brushedStreaks = svgDataURL (`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="160">
  <filter id="f"><feTurbulence type="fractalNoise" baseFrequency="0.0012 0.8" numOctaves="2" seed="3"/>
  <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.32 -0.06"/></filter>
  <rect width="${width}" height="160" filter="url(#f)"/></svg>`);

function getHTML()
{
    return `
<style>
:host {
    display: block;
    position: relative;
    width: ${width}px;
    height: ${height}px;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
    -webkit-user-select: none;
    font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
}

* { box-sizing: border-box; }

.head {
    position: absolute;
    left: 0;
    top: 22px;
    width: ${width}px;
    height: ${height - 22}px;
    border-radius: 12px;
    background-color: #161616;
    background-image: ${tolexGrain},
                      repeating-linear-gradient(45deg, rgba(255,255,255,0.035) 0 1px, transparent 1px 4px),
                      repeating-linear-gradient(-45deg, rgba(0,0,0,0.35) 0 1px, transparent 1px 4px);
    box-shadow: inset 0 2px 1px rgba(255,255,255,0.12), inset 0 -3px 6px rgba(0,0,0,0.6),
                inset 0 0 0 2px #0a0a0a, inset 0 0 18px rgba(0,0,0,0.7);
}

/* The welt piping round the front */
.piping {
    position: absolute;
    left: 10px;
    top: 10px;
    right: 10px;
    bottom: 10px;
    border-radius: 7px;
    border: 2px solid #0c0c0c;
    box-shadow: 0 1px 0 rgba(255,255,255,0.07), inset 0 1px 0 rgba(255,255,255,0.07);
}

.handle {
    position: absolute;
    left: ${width / 2 - 140}px;
    top: 1px;
    width: 280px;
    height: 24px;
}

.strap {
    position: absolute;
    left: 30px;
    right: 30px;
    top: 0;
    height: 20px;
    border-radius: 10px 10px 4px 4px;
    background-color: #1b1b1b;
    background-image: ${tolexGrain}, linear-gradient(#444, #1a1a1a 45%, #0b0b0b);
    box-shadow: 0 2px 3px rgba(0,0,0,0.7), inset 0 1px 1px rgba(255,255,255,0.25);
}

/* Stitching along the strap */
.strap::after {
    content: "";
    position: absolute;
    left: 10px;
    right: 10px;
    top: 4px;
    border-top: 1px dashed rgba(230,230,220,0.5);
}

/* The chrome brackets that hold the strap's ends, seen edge-on */
.bracket {
    position: absolute;
    top: 9px;
    width: 46px;
    height: 13px;
    border-radius: 2px 2px 0 0;
    background: linear-gradient(#fbfbf8, #c9cac5 30%, #6f706c 55%, #d6d7d2 80%, #8a8b87);
    box-shadow: 0 1px 2px rgba(0,0,0,0.8), inset 0 0 0 1px rgba(0,0,0,0.25);
}

.bracket::after {
    content: "";
    position: absolute;
    top: 4px;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: radial-gradient(circle at 35% 35%, #fff, #777 70%);
    box-shadow: 0 0 0 1px rgba(0,0,0,0.35);
}

.bracket.left { left: 0; }
.bracket.left::after { left: 8px; }
.bracket.right { right: 0; }
.bracket.right::after { right: 8px; }

.panel {
    position: absolute;
    left: 18px;
    top: 92px;
    width: ${width - 36}px;
    height: 150px;
    border-radius: 3px;
    background-color: #cfd0cb;
    background-image: ${brushedStreaks},
                      linear-gradient(180deg, #e2e3de 0%, #c9cac4 45%, #d6d7d1 70%, #b9bab4 100%);
    box-shadow: 0 0 0 1px #050505, 0 -1px 0 1px rgba(255,255,255,0.08),
                inset 0 1px 0 rgba(255,255,255,0.8), inset 0 -1px 1px rgba(0,0,0,0.35),
                inset 0 8px 10px -8px rgba(0,0,0,0.5);
}

.tick {
    position: absolute;
    top: 9px;
    width: 2px;
    height: 13px;
    background: #141414;
}

.knob {
    position: absolute;
    top: 27px;
    width: ${knobSize}px;
    height: ${knobSize}px;
    border-radius: 50%;
    cursor: ns-resize;
    touch-action: none;
    outline: none;
    box-shadow: 0 5px 7px rgba(0,0,0,0.45), 0 1px 2px rgba(0,0,0,0.6);
}

.knob.keyboard-focus {
    box-shadow: 0 5px 7px rgba(0,0,0,0.45), 0 0 0 3px rgba(190,40,30,0.55);
}

.knob > * {
    position: absolute;
    border-radius: 50%;
    pointer-events: none;
}

.knob-skirt {
    left: 0;
    top: 0;
    width: 100%;
    height: 100%;
}

.knob-skirt circle { fill: #141414; }

.knob-numbers text {
    fill: #ecebe3;
    font: 700 9px "Helvetica Neue", Helvetica, Arial, sans-serif;
    text-anchor: middle;
    dominant-baseline: central;
}

/* Lighting on the skirt, which stays put as the knob turns */
.knob-skirt-shade {
    left: 0;
    top: 0;
    width: 100%;
    height: 100%;
    background: radial-gradient(circle at 35% 25%, rgba(255,255,255,0.16), transparent 55%),
                radial-gradient(circle at 50% 50%, transparent 62%, rgba(0,0,0,0.45) 100%);
}

/* The knurl's teeth and the cap's machining turn with the skirt, under
   shadows and highlights that stay put */
.knob-turning,
.knob-knurl::after,
.knob-cap::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 50%;
}

.knob-turning {
    transform: rotate(var(--knob-angle, 0deg));
}

.knob-knurl {
    left: 17px;
    top: 17px;
    width: 38px;
    height: 38px;
    box-shadow: 0 2px 3px rgba(0,0,0,0.7), 0 0 0 1px #000;
}

.knob-knurl .knob-turning {
    background: repeating-conic-gradient(#050505 0deg 5deg, #2e2e2e 5deg 10deg);
}

.knob-knurl::after {
    background: radial-gradient(circle at 40% 30%, rgba(255,255,255,0.22), transparent 60%);
}

.knob-cap {
    left: 23px;
    top: 23px;
    width: 26px;
    height: 26px;
}

.knob-cap .knob-turning {
    background: conic-gradient(from 20deg, #e9e9e6, #9a9b97, #f2f2ef, #a5a6a2, #e6e6e3, #8f908c, #efefec, #a3a4a0, #e9e9e6);
}

.knob-cap::after {
    background: radial-gradient(circle at 38% 30%, rgba(255,255,255,0.9), rgba(255,255,255,0) 45%);
    box-shadow: inset 0 0 0 1px rgba(0,0,0,0.25), inset 0 -2px 3px rgba(0,0,0,0.25);
}

.label {
    position: absolute;
    top: 110px;
    width: 100px;
    height: 14px;
    line-height: 14px;
    text-align: center;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #151515;
    white-space: nowrap;
}

.label.showing-value {
    font-weight: 500;
    letter-spacing: 0.02em;
    color: #8c1c14;
}

.sublabel {
    position: absolute;
    top: 128px;
    height: 12px;
    line-height: 12px;
    text-align: center;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: #151515;
}

.jack {
    position: absolute;
    left: 50px;
    top: 47px;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: radial-gradient(circle at 50% 50%, #050505 0 6px, #2b2b2b 6.5px 7.5px, transparent 8px),
                conic-gradient(from 10deg, #f5f5f2, #8c8d89, #e8e8e5, #7f807c, #f0f0ed, #8a8b87, #f5f5f2);
    box-shadow: 0 3px 4px rgba(0,0,0,0.45), inset 0 0 0 1px rgba(0,0,0,0.3);
}

.jack-number {
    position: absolute;
    left: 57px;
    top: 24px;
    width: 20px;
    text-align: center;
    font-size: 11px;
    font-weight: 700;
    color: #151515;
}

.jewel-bezel {
    position: absolute;
    left: ${powerX - 18}px;
    top: 45px;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: conic-gradient(from 30deg, #f5f5f2, #8c8d89, #e8e8e5, #7f807c, #f0f0ed, #8a8b87, #f5f5f2);
    box-shadow: 0 3px 4px rgba(0,0,0,0.45);
    cursor: pointer;
    outline: none;
}

.jewel-bezel.keyboard-focus {
    box-shadow: 0 3px 4px rgba(0,0,0,0.45), 0 0 0 3px rgba(190,40,30,0.55);
}

.jewel {
    position: absolute;
    left: 6px;
    top: 6px;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: radial-gradient(circle at 40% 35%, #fff2ea 0 1.5px, #ff6a4f 3px, #e3180c 6px, #8f0700 11px, #4a0200 12px),
                repeating-conic-gradient(rgba(255,255,255,0.18) 0deg 30deg, rgba(0,0,0,0.18) 30deg 60deg);
    background-blend-mode: overlay;
    box-shadow: 0 0 12px 3px rgba(255,60,30,0.55), inset 0 0 3px rgba(0,0,0,0.6);
    transition: box-shadow 0.15s, filter 0.15s;
}

/* Unlit: dark red glass with just a reflection */
.off .jewel {
    background: radial-gradient(circle at 40% 35%, rgba(255,235,225,0.75) 0 1.5px, #6e1410 3px, #4a0a07 7px, #2a0402 11px, #160100 12px),
                repeating-conic-gradient(rgba(255,255,255,0.12) 0deg 30deg, rgba(0,0,0,0.25) 30deg 60deg);
    box-shadow: inset 0 0 3px rgba(0,0,0,0.8);
}

/* A chrome toggle with a long tapered lever, on a hex nut. The lever flips through
   the vertical (scaleY) between up and down, and its shadow falls down and to the right. */
.toggle {
    position: absolute;
    left: ${modelSwitchX - 26}px;
    top: 35px;
    width: 52px;
    height: 56px;
    border-radius: 12px;
    cursor: pointer;
    outline: none;
}

.toggle.keyboard-focus {
    box-shadow: 0 0 0 3px rgba(190,40,30,0.55);
}

.toggle svg {
    width: 100%;
    height: 100%;
    overflow: visible;
}

.toggle .lever,
.toggle .lever-shadow {
    transition: transform 0.08s ease-in;
}

.toggle .lever-shadow           { transform: translate(2px, 3px); }
.toggle.lite .lever-shadow      { transform: translate(2px, 3px) scaleY(-1); }
.toggle.lite .lever             { transform: scaleY(-1); }

.toggle-legend {
    position: absolute;
    left: ${modelSwitchX - 30}px;
    width: 60px;
    height: 10px;
    line-height: 10px;
    text-align: center;
    font-size: 8px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: #151515;
}

.logo-plate {
    position: absolute;
    left: 48px;
    top: 254px;
    width: 190px;
    height: 62px;
    border-radius: 10px;
    background: linear-gradient(#202020, #070707);
    box-shadow: 0 0 0 2px #b9bab5, 0 0 0 3px #4a4a48, 0 4px 6px rgba(0,0,0,0.7),
                inset 0 1px 2px rgba(255,255,255,0.15);
}

.logo-shadow {
    position: absolute;
    left: 16px;
    top: 6px;
    right: 16px;
    bottom: 6px;
    filter: drop-shadow(0 1px 0 rgba(0,0,0,0.9)) drop-shadow(0 -1px 0 rgba(255,255,255,0.12));
}

/* The Cmajor logo in chrome */
.logo {
    width: 100%;
    height: 100%;
    -webkit-mask: url("${cmajorLogoInlineSvg}") center / contain no-repeat;
    mask: url("${cmajorLogoInlineSvg}") center / contain no-repeat;
    background: linear-gradient(#ffffff, #c9cac5 40%, #8e8f8a 55%, #e6e6e2 75%, #b5b6b1);
}

.model-name {
    position: absolute;
    right: 46px;
    top: 268px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.3em;
    color: #b9bab5;
    opacity: 0.75;
}
</style>

<div class="head">
  <div class="piping"></div>
</div>

<div class="handle">
  <div class="bracket left"></div>
  <div class="bracket right"></div>
  <div class="strap"></div>
</div>

<div class="panel">
  <div class="jack-number">1</div>
  <div class="jack"></div>
  <div class="label" style="left: 17px">INSTRUMENT</div>

  ${knobs.map (getKnobHTML).join ("")}

  <div class="sublabel" style="left: ${knobs[1].x}px; width: ${knobs[3].x - knobs[1].x}px">TONE</div>

  <div class="toggle-legend" style="top: 23px">FULL</div>
  <div id="model-switch" class="toggle" role="switch" tabindex="0" aria-label="Full model">${getToggleSVG()}</div>
  <div class="toggle-legend" style="top: 93px">LITE</div>
  <div class="label" style="left: ${modelSwitchX - 50}px">MODEL</div>

  <div id="power" class="jewel-bezel" role="switch" tabindex="0" aria-label="Power"><div class="jewel"></div></div>
  <div class="label" style="left: ${powerX - 50}px">POWER</div>
</div>

<div class="logo-plate"><div class="logo-shadow"><div class="logo" role="img" aria-label="Cmajor"></div></div></div>
<div class="model-name">MODELLED AMP</div>
`;
}

export default function createPatchView (patchConnection)
{
    const customElementName = "modelled-amp-patch-view";

    if (! window.customElements.get (customElementName))
        window.customElements.define (customElementName, AmpHeadView);

    return new (window.customElements.get (customElementName)) (patchConnection);
}
