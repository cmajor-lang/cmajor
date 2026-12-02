//
//     ,ad888ba,                              88
//    d8"'    "8b
//   d8            88,dba,,adba,   ,aPP8A.A8  88     The Cmajor Toolkit
//   Y8,           88    88    88  88     88  88
//    Y8a.   .a8P  88    88    88  88,   ,88  88     (C)2024 Cmajor Software Ltd
//     '"Y888Y"'   88    88    88  '"8bbP"Y8  88     https://cmajor.dev
//                                           ,88
//                                        888P"
//
//  This code may be used under either a GPLv3 or commercial
//  license: see LICENSE.md for more details.

/*
    GUI for the ZitaReverb patch.

    Four of the reverb's controls (Low RT60, Crossover, Mid RT60 and HF Damping) together
    set one thing: how long each frequency rings for. So the main display draws that as a
    curve of decay time (RT60) against frequency, with handles you can drag:

        orange handle   up/down = Low RT60, left/right = Crossover
        blue handle     up/down = Mid RT60
        red handle      left/right = HF Damping (the frequency at which the decay time
                        has fallen to half the mid value)

    The shading under the curve shows how much of the reverb tail is left at each frequency
    and time: the decay is exponential, so it falls by -60dB * t / RT60, reaching -60dB at
    the curve. The fainter lines are the -20 and -40dB contours.

    Nothing here is approximate. The curves are calculated with the same equations as the
    DSP, so keep these functions in sync with ZitaReverb.cmajor:

        getLineFilterCoefficients()   ReverbCore::Filter::setParams() and ReverbCore::prepare()
        getDecayTime()                the response of ReverbCore::Filter::process()
        getEQMagnitudeDb()            ParametericEQ::calculateFilterSettings() and process()
        getDryGain(), getWetGain()    DryWetMixer::prepare()
        computeEarlyResponse()        ReverbCore::init() and main(), run on an impulse

    Mouse controls: drag a handle or value, hold shift for fine adjustment, double-click
    to reset. Every value can also be focused and changed with the arrow keys.
*/

//==============================================================================
// The parameters, with the ranges from their annotations in ZitaReverb.cmajor. These are
// replaced by the annotations in the patch's status when it arrives.

const defaultParameters = {
    delay:      { endpointID: "delayIn",      label: "Pre-delay",   min: 20,  max: 100,   init: 40,   unit: "ms" },
    crossover:  { endpointID: "crossoverIn",  label: "Crossover",   min: 50,  max: 1000,  init: 200,  unit: "hz",  isLog: true },
    rtLow:      { endpointID: "rtLowIn",      label: "Low RT60",    min: 1,   max: 8,     init: 3,    unit: "secs" },
    rtMid:      { endpointID: "rtMidIn",      label: "Mid RT60",    min: 1,   max: 8,     init: 2,    unit: "secs" },
    damping:    { endpointID: "dampingIn",    label: "HF Damping",  min: 1.5, max: 24,    init: 6,    unit: "khz", isLog: true },
    eq1Freq:    { endpointID: "eq1FreqIn",    label: "EQ 1 Freq",   min: 40,  max: 2500,  init: 400,  unit: "hz",  isLog: true },
    eq1Gain:    { endpointID: "eq1GainIn",    label: "EQ 1 Gain",   min: -15, max: 15,    init: 0,    unit: "db" },
    eq2Freq:    { endpointID: "eq2FreqIn",    label: "EQ 2 Freq",   min: 160, max: 10000, init: 4000, unit: "hz",  isLog: true },
    eq2Gain:    { endpointID: "eq2GainIn",    label: "EQ 2 Gain",   min: -15, max: 15,    init: 0,    unit: "db" },
    mix:        { endpointID: "mixIn",        label: "Mix",         min: 0,   max: 100,   init: 50,   unit: "%" }
};

// Constants copied from ReverbCore in ZitaReverb.cmajor
const delayParams1 = [ 20346e-6, 24421e-6, 31604e-6, 27333e-6, 22904e-6, 29291e-6, 13458e-6, 19123e-6 ];
const delayParams2 = [ 153129e-6, 210389e-6, 127837e-6, 256891e-6, 174713e-6, 192303e-6, 125000e-6, 219991e-6 ];

/// The Delay processor subtracts this from the pre-delay setting, because the reverb's
/// diffusers already delay the sound by roughly this much
const builtInDelayMs = 20;

// Display ranges
const minFrequency   = 20;
const maxFrequency   = 20000;
const maxDisplayTime = 8.5;     // seconds, at the top of the decay display
const eqDisplayRange = 16;      // the EQ display shows +/- this many dB
const earlyWindowMs  = 150;     // the length of the start of the impulse response shown under the pre-delay
const curvePoints    = 320;     // how many frequencies the curves are calculated at
const fieldRows      = 150;     // the vertical resolution of the shading under the decay curve
const meterChunkFrames = 1024;  // how many frames each level meter update covers
const meterReleaseTime = 0.3;   // seconds for the meters to fall back by a factor of e

/// The smallest size the layout works at. In a bigger window it reflows to fill the space;
/// in a smaller one it's laid out at this size's shape and scaled down to fit.
const minViewWidth  = 720;
const minViewHeight = 560;

const colours = {
    background: "#0b0e13",
    panel:      "#11151c",
    plot:       "#0d1117",
    line:       "#222935",
    text:       "#d7dde5",
    dim:        "#7a8594",
    faint:      "#4a5361",
    low:        "#ffb454",
    mid:        "#5ccfe6",
    damping:    "#f07178",
    eq1:        "#a6e3a1",
    eq2:        "#c3a6ff",
    dry:        "#95a1b2",
    wet:        "#5ccfe6"
};

const monoFont = `"SF Mono", ui-monospace, Menlo, Consolas, monospace`;

//==============================================================================
const clamp    = (v, low, high) => Math.min (high, Math.max (low, v));
const gainToDb = (gain) => gain > 1e-10 ? 20 * Math.log10 (gain) : -200;

function formatFrequency (hz)
{
    if (hz >= 10000)  return (hz / 1000).toFixed (1) + " kHz";
    if (hz >= 1000)   return (hz / 1000).toFixed (2) + " kHz";
    return hz.toFixed (0) + " Hz";
}

function formatValue (info, value)
{
    switch (info.unit)
    {
        case "hz":    return formatFrequency (value);
        case "khz":   return formatFrequency (value * 1000);
        case "secs":  return value.toFixed (2) + " s";
        case "ms":    return value.toFixed (0) + " ms";
        case "db":    return (value > 0.05 ? "+" : "") + value.toFixed (1).replace ("-", "\u2212") + " dB";
        default:      return value.toFixed (0) + " %";
    }
}

/// Maps a parameter value to 0..1, logarithmically for frequencies
function toNormalised (info, value)
{
    return info.isLog ? Math.log (value / info.min) / Math.log (info.max / info.min)
                      : (value - info.min) / (info.max - info.min);
}

function fromNormalised (info, proportion)
{
    proportion = clamp (proportion, 0, 1);
    return info.isLog ? info.min * Math.pow (info.max / info.min, proportion)
                      : info.min + proportion * (info.max - info.min);
}

//==============================================================================
// The reverb's feedback filters
//
// Each of the eight feedback loops has a filter (ReverbCore::Filter) made of a gain, a low
// shelf at the crossover frequency and a one-pole low-pass for the HF damping. Its settings
// make each loop lose 60dB in Mid RT60 seconds at mid frequencies, in Low RT60 seconds at
// low frequencies, and in Mid RT60 / 2 seconds at the damping frequency.

/// The filter settings for a loop of length `del` seconds, as in ReverbCore::Filter::setParams()
function getLineFilterCoefficients (values, del, sampleRate)
{
    const wlo = 6.2832 * values.crossover / sampleRate;
    const dampingHz = values.damping * 1000;
    const chi = dampingHz > 0.49 * sampleRate ? 2 : 1 - Math.cos (6.2832 * dampingHz / sampleRate);

    const gmf = Math.pow (0.001, del / values.rtMid);
    const glo = Math.pow (0.001, del / values.rtLow) / gmf - 1;
    const g = Math.pow (0.001, del / (0.5 * values.rtMid)) / gmf;
    const t = (1 - g * g) / (2 * g * g * chi);
    const whi = (Math.sqrt (1 + 4 * t) - 1) / (2 * t);

    return { gmf, glo, wlo, whi };
}

/// The complex response at angular frequency w of the one-pole low-pass  s += a * (x - s)
function getOnePoleResponse (a, w)
{
    const b = 1 - a;
    const real = 1 - b * Math.cos (w), imag = b * Math.sin (w);
    const d = real * real + imag * imag;
    return { real: a * real / d, imag: -a * imag / d };
}

/// Each loop loses |H(f)| on every trip round its delay of `del` seconds, so it takes
/// -3 * del / log10 |H(f)| seconds to fall by 60dB. The design makes this almost the same
/// for all eight loops, and we show their average.
function getDecayTime (lineFilters, frequency, sampleRate)
{
    const w = 2 * Math.PI * Math.min (frequency, 0.499 * sampleRate) / sampleRate;
    let total = 0;

    for (const { del, coefficients: c } of lineFilters)
    {
        const shelf = getOnePoleResponse (c.wlo, w);
        const damping = getOnePoleResponse (c.whi, w);
        const magnitude = c.gmf * Math.hypot (1 + c.glo * shelf.real, c.glo * shelf.imag)
                                * Math.hypot (damping.real, damping.imag);

        total += magnitude < 1 ? -3 * del / Math.log10 (magnitude) : 100;
    }

    return total / lineFilters.length;
}

//==============================================================================
/// The magnitude response of one of the output EQs (ParametericEQ). This is a Regalia-Mitra
/// peaking filter: H = 1 + (g - 1) / 2 * (1 - A), where A is a second order allpass,
/// A(z) = (c2 + c1 (1 + c2) z^-1 + z^-2) / (1 + c1 (1 + c2) z^-1 + c2 z^-2)
function getEQMagnitudeDb (centreFrequency, gainDb, frequency, sampleRate)
{
    const g = Math.pow (10, 0.05 * gainDb);
    const f = centreFrequency * Math.PI / sampleRate;
    const b = 2 * f / Math.sqrt (g);
    const gg = 0.5 * (g - 1);
    const c1 = -Math.cos (2 * f);
    const c2 = (1 - b) / (1 + b);
    const k = c1 * (1 + c2);

    const w = 2 * Math.PI * Math.min (frequency, 0.499 * sampleRate) / sampleRate;
    const z1Real = Math.cos (w),     z1Imag = -Math.sin (w);
    const z2Real = Math.cos (2 * w), z2Imag = -Math.sin (2 * w);

    const numReal = c2 + k * z1Real + z2Real,     numImag = k * z1Imag + z2Imag;
    const denReal = 1 + k * z1Real + c2 * z2Real, denImag = k * z1Imag + c2 * z2Imag;
    const den = denReal * denReal + denImag * denImag;
    const allpassReal = (numReal * denReal + numImag * denImag) / den;
    const allpassImag = (numImag * denReal - numReal * denImag) / den;

    return gainToDb (Math.hypot (1 + gg * (1 - allpassReal), -gg * allpassImag));
}

/// The dry and wet gains for a mix setting of 0 to 100%, as in DryWetMixer::prepare()
const getDryGain = (mix) => { const m = mix * 0.01; return (1 - m) * (1 + m); };
const getWetGain = (mix) => { const m = mix * 0.01; return 0.7 * m * (2 - m); };

//==============================================================================
/// Runs the ReverbCore algorithm on an impulse, and returns the first part of the left
/// channel of its output (not including the pre-delay)
function computeEarlyResponse (values, sampleRate)
{
    const length = Math.round (earlyWindowMs * 0.001 * sampleRate);
    const k1 = delayParams1.map (d => Math.floor (d * sampleRate + 0.5));
    const k2 = delayParams2.map (d => Math.floor (d * sampleRate + 0.5));

    // Each loop is a delay of k2 samples, made from a k1 sample allpass diffuser followed by a plain delay
    const diffusers = k1.map ((k, i) => ({ line: new Float32Array (k), pos: 0, c: (i & 1) ? -0.6 : 0.6 }));
    const delays = k2.map ((k, i) => ({ line: new Float32Array (k - k1[i]), pos: 0 }));
    const filters = delayParams2.map (del => ({ ...getLineFilterCoefficients (values, del, sampleRate), slo: 0, shi: 0 }));
    const inputSigns = [1, 1, -1, -1, 1, 1, -1, -1];
    const g = Math.sqrt (0.125);
    const wetLevel = 1 / Math.sqrt (values.rtMid);
    const x = new Float64Array (8);
    const result = new Float32Array (length);

    const shuffle = (a, b) => { const diff = x[a] - x[b]; x[a] += x[b]; x[b] = diff; };

    for (let n = 0; n < length; ++n)
    {
        const input = n === 0 ? 0.3 : 0;

        for (let i = 0; i < 8; ++i)
        {
            const diffuser = diffusers[i];
            const z = diffuser.line[diffuser.pos];
            const v = delays[i].line[delays[i].pos] + inputSigns[i] * input - diffuser.c * z;
            diffuser.line[diffuser.pos] = v;
            diffuser.pos = (diffuser.pos + 1) % diffuser.line.length;
            x[i] = z + diffuser.c * v;
        }

        shuffle (0, 1); shuffle (2, 3); shuffle (4, 5); shuffle (6, 7);
        shuffle (0, 2); shuffle (1, 3); shuffle (4, 6); shuffle (5, 7);
        shuffle (0, 4); shuffle (1, 5); shuffle (2, 6); shuffle (3, 7);

        result[n] = wetLevel * (x[1] + x[2]);

        for (let i = 0; i < 8; ++i)
        {
            const f = filters[i];
            const filterIn = g * x[i];
            f.slo += f.wlo * (filterIn - f.slo) + 1e-10;
            f.shi += f.whi * (filterIn + f.glo * f.slo - f.shi);
            delays[i].line[delays[i].pos] = f.gmf * f.shi;
            delays[i].pos = (delays[i].pos + 1) % delays[i].line.length;
        }
    }

    return result;
}

//==============================================================================
/// A lookup table of RGB colours for the shading under the decay curve, from 0 (no
/// energy left) to 255 (all of it)
const shadingColours = (() =>
{
    const stops = [[0, [13, 17, 23]], [0.18, [14, 38, 58]], [0.42, [20, 92, 128]], [0.68, [66, 176, 212]], [0.88, [178, 236, 248]], [1, [248, 253, 255]]];
    const table = new Uint8ClampedArray (256 * 3);

    for (let i = 0; i < 256; ++i)
    {
        const v = i / 255;
        let s = 0;

        while (s < stops.length - 2 && v > stops[s + 1][0])
            ++s;

        const [v0, c0] = stops[s], [v1, c1] = stops[s + 1];
        const t = (v - v0) / (v1 - v0);

        for (let k = 0; k < 3; ++k)
            table[i * 3 + k] = c0[k] + t * (c1[k] - c0[k]);
    }

    return table;
})();

//==============================================================================
// Plot coordinate helpers. An area is { x, y, w, h } in CSS pixels.

const frequencyToX = (area, f) => area.x + area.w * Math.log (f / minFrequency) / Math.log (maxFrequency / minFrequency);
const xToFrequency = (area, x) => minFrequency * Math.pow (maxFrequency / minFrequency, (x - area.x) / area.w);
const timeToY      = (area, t) => area.y + area.h * (1 - t / maxDisplayTime);
const yToTime      = (area, y) => maxDisplayTime * (1 - (y - area.y) / area.h);
const dbToY        = (area, db) => area.y + area.h * (0.5 - db / (2 * eqDisplayRange));
const yToDb        = (area, y) => (0.5 - (y - area.y) / area.h) * 2 * eqDisplayRange;

function drawFrequencyGrid (ctx, area)
{
    ctx.font = "10px " + monoFont;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;

    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000])
    {
        const x = Math.round (frequencyToX (area, f)) + 0.5;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
        ctx.beginPath(); ctx.moveTo (x, area.y); ctx.lineTo (x, area.y + area.h); ctx.stroke();

        ctx.fillStyle = colours.faint;
        ctx.fillText (f >= 1000 ? (f / 1000) + "k" : String (f), clamp (x, area.x + 8, area.x + area.w - 10), area.y + area.h + 6);
    }
}

function drawHandle (ctx, x, y, colour, isFocused, text)
{
    if (isFocused)
    {
        ctx.fillStyle = colour + "33";
        ctx.beginPath(); ctx.arc (x, y, 15, 0, 2 * Math.PI); ctx.fill();
    }

    ctx.fillStyle = colour;
    ctx.strokeStyle = colours.plot;
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc (x, y, isFocused ? 8 : 6.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();

    if (text)
    {
        ctx.fillStyle = colours.plot;
        ctx.font = "bold 9px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText (text, x, y + 0.5);
    }
}

/// Draws a small box of text next to a point, keeping it inside the plot area
function drawTag (ctx, area, x, y, colour, lines, preferLeft)
{
    ctx.font = "10px " + monoFont;
    const width = Math.max (...lines.map (l => ctx.measureText (l).width)) + 10;
    const height = lines.length * 13 + 5;
    let left = preferLeft ? x - width - 12 : x + 12;
    let top = y - height - 8;

    if (left + width > area.x + area.w)  left = x - width - 12;
    if (left < area.x)                   left = x + 12;
    if (top < area.y)                    top = y + 10;

    ctx.fillStyle = "rgba(13, 17, 23, 0.85)";
    ctx.strokeStyle = colour + "88";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect (left + 0.5, top + 0.5, width, height, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = colours.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    lines.forEach ((line, i) => ctx.fillText (line, left + 5, top + 4 + i * 13));
}

//==============================================================================
class ZitaReverbView extends HTMLElement
{
    constructor (patchConnection)
    {
        super();
        this.patchConnection = patchConnection;
        this.parameters = structuredClone (defaultParameters);
        this.values = Object.fromEntries (Object.entries (this.parameters).map (([name, info]) => [name, info.init]));
        this.sampleRate = 48000;

        this.curves = {
            frequencies:    Float64Array.from ({ length: curvePoints }, (_, i) => minFrequency * Math.pow (maxFrequency / minFrequency, (i + 0.5) / curvePoints)),
            decayTimes:     new Float64Array (curvePoints),
            eq1Db:          new Float64Array (curvePoints),
            eq2Db:          new Float64Array (curvePoints),
            lineFilters:    [],
            earlyResponse:  null,
            earlyResponseSettings: ""
        };

        this.meters = { in: { peak: 0, shown: 0 }, out: { peak: 0, shown: 0 } };
        this.needsRedraw = true;
        this.fieldNeedsRedraw = true;

        this.root = this.attachShadow ({ mode: "open" });
        this.root.innerHTML = this.getHTML();
        this.layout = this.root.querySelector (".zita");
        this.uiScale = 1;
        this.plotViews = [];

        this.decayView = this.createPlotView ("#decay-canvas", { left: 44, right: 14, top: 28, bottom: 24 });
        this.eqView    = this.createPlotView ("#eq-canvas",    { left: 44, right: 14, top: 28, bottom: 22 });
        this.earlyView = this.createPlotView ("#early-canvas", { left: 2,  right: 2,  top: 4,  bottom: 14 });
        this.mixView   = this.createPlotView ("#mix-canvas",   { left: 2,  right: 2,  top: 6,  bottom: 4 });

        this.fieldCanvas = document.createElement ("canvas");
        this.fieldCanvas.width = curvePoints;
        this.fieldCanvas.height = fieldRows;
        this.fieldContext = this.fieldCanvas.getContext ("2d");
        this.fieldImage = this.fieldContext.createImageData (curvePoints, fieldRows);

        this.addHandleDragging (this.decayView, () => this.getDecayHandles());
        this.addHandleDragging (this.eqView, () => this.getEQHandles());

        for (const element of this.root.querySelectorAll (".scrub"))   this.setupScrubbableValue (element);
        for (const element of this.root.querySelectorAll (".slider"))  this.setupSlider (element);

        this.recalculate();
        this.updateControls();
    }

    connectedCallback()
    {
        // The status gives us the sample rate, and each parameter's range from its annotation
        this.statusListener = (status) =>
        {
            this.sampleRate = status?.sampleRate || this.sampleRate;

            for (const endpoint of status?.details?.inputs ?? [])
            {
                for (const info of Object.values (this.parameters))
                {
                    if (info.endpointID === endpoint.endpointID && endpoint.annotation)
                    {
                        info.min  = endpoint.annotation.min  ?? info.min;
                        info.max  = endpoint.annotation.max  ?? info.max;
                        info.init = endpoint.annotation.init ?? info.init;
                    }
                }
            }

            this.curves.earlyResponseSettings = "";
            this.recalculate();
            this.updateControls();
        };

        this.parameterListener = ({ endpointID, value }) =>
        {
            const name = this.getParameterName (endpointID);

            if (name)
            {
                this.values[name] = Number (value);
                this.recalculate();
                this.updateControls();
            }
        };

        // Each update gives us the min and max sample values for each channel over a chunk of frames
        const getPeak = (chunk) => Math.max (...chunk.min.map (Math.abs), ...chunk.max.map (Math.abs));
        this.inputLevelListener  = (chunk) => { this.meters.in.peak  = Math.max (this.meters.in.peak,  getPeak (chunk)); };
        this.outputLevelListener = (chunk) => { this.meters.out.peak = Math.max (this.meters.out.peak, getPeak (chunk)); };

        this.patchConnection.addStatusListener (this.statusListener);
        this.patchConnection.addAllParameterListener (this.parameterListener);
        this.patchConnection.addEndpointListener ("in", this.inputLevelListener, meterChunkFrames);
        this.patchConnection.addEndpointListener ("out", this.outputLevelListener, meterChunkFrames);
        this.patchConnection.requestStatusUpdate();

        for (const info of Object.values (this.parameters))
            this.patchConnection.requestParameterValue (info.endpointID);

        // The host gives us a fixed size from the manifest's view width and height, but we
        // want to fill whatever space the window has
        this.style.width = "100%";
        this.style.height = "100%";

        this.resizeObserver = new ResizeObserver (() => this.updateLayoutSize());
        this.resizeObserver.observe (this);
        this.updateLayoutSize();

        let lastFrameTime = performance.now();

        const drawFrame = (now) =>
        {
            this.updateMeters (Math.min (0.25, (now - lastFrameTime) / 1000));
            lastFrameTime = now;

            if (this.needsRedraw)
            {
                this.needsRedraw = false;
                this.drawDecayDisplay();
                this.drawEQDisplay();
                this.drawEarlyResponse();
                this.drawMixLaw();
            }

            this.animationFrame = requestAnimationFrame (drawFrame);
        };

        this.animationFrame = requestAnimationFrame (drawFrame);
    }

    disconnectedCallback()
    {
        cancelAnimationFrame (this.animationFrame);
        this.resizeObserver.disconnect();
        this.patchConnection.removeStatusListener (this.statusListener);
        this.patchConnection.removeAllParameterListener (this.parameterListener);
        this.patchConnection.removeEndpointListener ("in", this.inputLevelListener);
        this.patchConnection.removeEndpointListener ("out", this.outputLevelListener);
    }

    //==============================================================================
    // Parameters

    getParameterName (endpointID)
    {
        return Object.keys (this.parameters).find (name => this.parameters[name].endpointID === endpointID);
    }

    /// Changes a parameter's value here and in the patch. Call this between a
    /// beginGesture() and endGesture(), or use sendSingleChange().
    setValue (name, value)
    {
        const info = this.parameters[name];
        this.values[name] = clamp (value, info.min, info.max);
        this.patchConnection.sendEventOrValue (info.endpointID, this.values[name]);
        this.recalculate();
        this.updateControls();
    }

    beginGesture (names)  { for (const name of names) this.patchConnection.sendParameterGestureStart (this.parameters[name].endpointID); }
    endGesture (names)    { for (const name of names) this.patchConnection.sendParameterGestureEnd (this.parameters[name].endpointID); }

    /// Sends a value as a complete gesture, for one-off changes like a key press
    sendSingleChange (name, value)
    {
        this.beginGesture ([name]);
        this.setValue (name, value);
        this.endGesture ([name]);
    }

    resetToDefault (name)  { this.sendSingleChange (name, this.parameters[name].init); }

    formatParameter (name)  { return formatValue (this.parameters[name], this.values[name]); }

    //==============================================================================
    /// Recalculates the curves after a parameter or the sample rate changes
    recalculate()
    {
        const { values, sampleRate, curves } = this;
        curves.lineFilters = delayParams2.map (del => ({ del, coefficients: getLineFilterCoefficients (values, del, sampleRate) }));

        for (let i = 0; i < curvePoints; ++i)
        {
            const f = curves.frequencies[i];
            curves.decayTimes[i] = getDecayTime (curves.lineFilters, f, sampleRate);
            curves.eq1Db[i] = getEQMagnitudeDb (values.eq1Freq, values.eq1Gain, f, sampleRate);
            curves.eq2Db[i] = getEQMagnitudeDb (values.eq2Freq, values.eq2Gain, f, sampleRate);
        }

        const earlyResponseSettings = [values.crossover, values.rtLow, values.rtMid, values.damping, sampleRate].join();

        if (earlyResponseSettings !== curves.earlyResponseSettings)
        {
            curves.earlyResponseSettings = earlyResponseSettings;
            curves.earlyResponse = computeEarlyResponse (values, sampleRate);
        }

        this.fieldNeedsRedraw = true;
        this.needsRedraw = true;
    }

    //==============================================================================
    // The HTML controls: values that can be dragged up and down, and horizontal sliders

    updateControls()
    {
        for (const element of this.root.querySelectorAll (".scrub, .slider"))
        {
            const name = element.dataset.param;
            const text = this.formatParameter (name);

            if (element.classList.contains ("scrub"))
                element.textContent = text;

            element.setAttribute ("aria-valuenow", this.values[name].toFixed (2));
            element.setAttribute ("aria-valuetext", text);
            element.setAttribute ("aria-valuemin", this.parameters[name].min);
            element.setAttribute ("aria-valuemax", this.parameters[name].max);
        }

        for (const element of this.root.querySelectorAll (".slider"))
            element.style.setProperty ("--position", toNormalised (this.parameters[element.dataset.param], this.values[element.dataset.param]));

        for (const element of this.root.querySelectorAll ("[data-value]"))
            element.textContent = this.formatParameter (element.dataset.value);
    }

    /// Arrow keys move a control by 1% of its range (0.2% with shift), page up/down by 10%
    addKeyboardHandling (element, name)
    {
        element.addEventListener ("keydown", (e) =>
        {
            const info = this.parameters[name];
            const position = toNormalised (info, this.values[name]);
            const step = e.shiftKey ? 0.002 : 0.01;

            const newPositions = {
                ArrowUp:    position + step,
                ArrowRight: position + step,
                ArrowDown:  position - step,
                ArrowLeft:  position - step,
                PageUp:     position + 0.1,
                PageDown:   position - 0.1,
                Home:       0,
                End:        1
            };

            if (e.key in newPositions)
            {
                e.preventDefault();
                this.sendSingleChange (name, fromNormalised (info, newPositions[e.key]));
            }
        });

        element.addEventListener ("dblclick", () => this.resetToDefault (name));
    }

    setupScrubbableValue (element)
    {
        const name = element.dataset.param;
        this.addKeyboardHandling (element, name);

        element.addEventListener ("pointerdown", (downEvent) =>
        {
            downEvent.preventDefault();
            element.focus();
            element.setPointerCapture (downEvent.pointerId);
            this.beginGesture ([name]);
            let lastY = downEvent.clientY;

            const onMove = (moveEvent) =>
            {
                const info = this.parameters[name];
                const change = (lastY - moveEvent.clientY) / (moveEvent.shiftKey ? 1000 : 200);
                lastY = moveEvent.clientY;
                this.setValue (name, fromNormalised (info, toNormalised (info, this.values[name]) + change));
            };

            const onRelease = () =>
            {
                element.removeEventListener ("pointermove", onMove);
                element.removeEventListener ("pointerup", onRelease);
                element.removeEventListener ("pointercancel", onRelease);
                this.endGesture ([name]);
            };

            element.addEventListener ("pointermove", onMove);
            element.addEventListener ("pointerup", onRelease);
            element.addEventListener ("pointercancel", onRelease);
        });

        element.addEventListener ("wheel", (e) =>
        {
            e.preventDefault();
            const info = this.parameters[name];
            this.sendSingleChange (name, fromNormalised (info, toNormalised (info, this.values[name]) - Math.sign (e.deltaY) * (e.shiftKey ? 0.002 : 0.01)));
        }, { passive: false });
    }

    setupSlider (element)
    {
        const name = element.dataset.param;
        this.addKeyboardHandling (element, name);

        const setFromPointer = (e) =>
        {
            const bounds = element.getBoundingClientRect();
            this.setValue (name, fromNormalised (this.parameters[name], (e.clientX - bounds.left) / bounds.width));
        };

        element.addEventListener ("pointerdown", (downEvent) =>
        {
            downEvent.preventDefault();
            element.focus();
            element.setPointerCapture (downEvent.pointerId);
            this.beginGesture ([name]);
            setFromPointer (downEvent);

            const onRelease = () =>
            {
                element.removeEventListener ("pointermove", setFromPointer);
                element.removeEventListener ("pointerup", onRelease);
                element.removeEventListener ("pointercancel", onRelease);
                this.endGesture ([name]);
            };

            element.addEventListener ("pointermove", setFromPointer);
            element.addEventListener ("pointerup", onRelease);
            element.addEventListener ("pointercancel", onRelease);
        });
    }

    updateMeters (secondsElapsed)
    {
        const release = Math.exp (-secondsElapsed / meterReleaseTime);

        for (const [name, meter] of Object.entries (this.meters))
        {
            meter.shown = Math.max (meter.peak, meter.shown * release);
            meter.peak = 0;

            const proportion = clamp ((gainToDb (meter.shown) + 60) / 60, 0, 1);
            this.root.getElementById ("meter-" + name).style.setProperty ("--level", proportion);
        }
    }

    //==============================================================================
    // Layout and canvases

    /// Fills the window when it's at least the minimum size. When it's smaller than that in
    /// either direction, lays out at a bigger size with the window's shape, and scales it down.
    updateLayoutSize()
    {
        const width = this.clientWidth, height = this.clientHeight;

        if (width === 0 || height === 0)
            return;

        const scale = Math.min (1, width / minViewWidth, height / minViewHeight);

        this.layout.style.width = (width / scale) + "px";
        this.layout.style.height = (height / scale) + "px";
        this.layout.style.transform = scale < 1 ? `scale(${scale})` : "none";

        if (scale !== this.uiScale)
        {
            this.uiScale = scale;

            for (const view of this.plotViews)
                this.resizeCanvas (view);
        }
    }

    createPlotView (selector, margins)
    {
        const canvas = this.root.querySelector (selector);
        const view = { canvas, ctx: canvas.getContext ("2d"), margins, width: 0, height: 0,
                       hover: null, hoverHandle: null, activeHandle: null };

        this.plotViews.push (view);
        new ResizeObserver (() => this.resizeCanvas (view)).observe (canvas);
        return view;
    }

    /// Matches a canvas's resolution to its size on screen. All drawing is done in the
    /// layout's coordinates, which are scaled by uiScale when the window is small.
    resizeCanvas (view)
    {
        const pixelsPerUnit = (window.devicePixelRatio || 1) * this.uiScale;
        view.width = view.canvas.clientWidth;
        view.height = view.canvas.clientHeight;
        view.canvas.width = Math.max (1, Math.round (view.width * pixelsPerUnit));
        view.canvas.height = Math.max (1, Math.round (view.height * pixelsPerUnit));
        view.ctx.setTransform (pixelsPerUnit, 0, 0, pixelsPerUnit, 0, 0);
        this.needsRedraw = true;
    }

    getPlotArea (view)
    {
        const m = view.margins;
        return { x: m.left, y: m.top, w: Math.max (1, view.width - m.left - m.right), h: Math.max (1, view.height - m.top - m.bottom) };
    }

    /// Lets the user drag a view's handles. getHandles() returns a list of
    /// { id, x, y, parameterNames, drag (x, y) }
    addHandleDragging (view, getHandles)
    {
        const canvas = view.canvas;
        let drag = null;

        const getPosition = (e) =>
        {
            const bounds = canvas.getBoundingClientRect();
            return { x: (e.clientX - bounds.left) / this.uiScale, y: (e.clientY - bounds.top) / this.uiScale };
        };

        const findHandle = (position) =>
        {
            let nearest = null, nearestDistance = 14;

            for (const handle of getHandles())
            {
                const distance = Math.hypot (handle.x - position.x, handle.y - position.y);

                if (distance < nearestDistance)
                {
                    nearest = handle;
                    nearestDistance = distance;
                }
            }

            return nearest;
        };

        canvas.addEventListener ("pointerdown", (e) =>
        {
            const position = getPosition (e);
            const handle = findHandle (position);

            if (! handle)
                return;

            e.preventDefault();
            canvas.setPointerCapture (e.pointerId);
            this.beginGesture (handle.parameterNames);

            // The handle follows a virtual position, which moves more slowly when shift is held
            drag = { handle, lastPosition: position, virtualPosition: { x: handle.x, y: handle.y } };
            view.activeHandle = handle.id;
            this.needsRedraw = true;
        });

        canvas.addEventListener ("pointermove", (e) =>
        {
            const position = getPosition (e);
            view.hover = position;
            this.needsRedraw = true;

            if (drag)
            {
                const scale = e.shiftKey ? 0.15 : 1;
                drag.virtualPosition.x += (position.x - drag.lastPosition.x) * scale;
                drag.virtualPosition.y += (position.y - drag.lastPosition.y) * scale;
                drag.lastPosition = position;
                drag.handle.drag (drag.virtualPosition.x, drag.virtualPosition.y);
            }
            else
            {
                view.hoverHandle = findHandle (position)?.id ?? null;
                canvas.style.cursor = view.hoverHandle ? "grab" : "crosshair";
            }
        });

        const endDrag = () =>
        {
            if (drag)
            {
                this.endGesture (drag.handle.parameterNames);
                view.hoverHandle = drag.handle.id;  // the pointer is still over the handle it let go of
            }

            drag = null;
            view.activeHandle = null;
            this.needsRedraw = true;
        };

        canvas.addEventListener ("pointerup", endDrag);
        canvas.addEventListener ("pointercancel", endDrag);

        canvas.addEventListener ("pointerleave", () =>
        {
            if (! drag)
            {
                view.hover = null;
                view.hoverHandle = null;
                this.needsRedraw = true;
            }
        });

        canvas.addEventListener ("dblclick", (e) =>
        {
            for (const name of findHandle (getPosition (e))?.parameterNames ?? [])
                this.resetToDefault (name);
        });
    }

    //==============================================================================
    // The decay display

    getPreDelaySeconds()  { return (this.values.delay - builtInDelayMs) * 0.001; }

    getDecayHandles()
    {
        const area = this.getPlotArea (this.decayView);
        const dampingHz = this.values.damping * 1000;

        return [
            {
                id: "low", colour: colours.low, parameterNames: ["crossover", "rtLow"],
                x: frequencyToX (area, this.values.crossover),
                y: timeToY (area, this.values.rtLow),
                drag: (x, y) => { this.setValue ("crossover", xToFrequency (area, x)); this.setValue ("rtLow", yToTime (area, y)); },
                getTag: () => ["LOW  " + this.formatParameter ("rtLow"), "XO   " + this.formatParameter ("crossover")]
            },
            {
                id: "mid", colour: colours.mid, parameterNames: ["rtMid"],
                x: frequencyToX (area, Math.sqrt (this.values.crossover * dampingHz)),
                y: timeToY (area, this.values.rtMid),
                drag: (x, y) => this.setValue ("rtMid", yToTime (area, y)),
                getTag: () => ["MID  " + this.formatParameter ("rtMid")]
            },
            {
                id: "damping", colour: colours.damping, parameterNames: ["damping"],
                x: frequencyToX (area, dampingHz),
                y: timeToY (area, getDecayTime (this.curves.lineFilters, dampingHz, this.sampleRate)),
                drag: (x) => this.setValue ("damping", xToFrequency (area, x) / 1000),
                getTag: () => ["DAMP " + this.formatParameter ("damping"), "RT60 here = \u00bd mid"]
            }
        ];
    }

    /// Draws the shading into the small field canvas, which is then stretched over the plot.
    /// At each frequency and time into the tail it shows how much is left: 1 - t / RT60 of the
    /// way from -60dB to the start.
    drawField()
    {
        const data = this.fieldImage.data;
        const preDelay = this.getPreDelaySeconds();

        for (let column = 0; column < curvePoints; ++column)
        {
            const decayTime = this.curves.decayTimes[column];

            for (let row = 0; row < fieldRows; ++row)
            {
                const t = maxDisplayTime * (1 - (row + 0.5) / fieldRows) - preDelay;
                const remaining = t >= 0 ? clamp (1 - t / decayTime, 0, 1) : 0;
                const colour = Math.round (255 * 0.62 * Math.pow (remaining, 1.4)) * 3;
                const i = (row * curvePoints + column) * 4;

                data[i]     = shadingColours[colour];
                data[i + 1] = shadingColours[colour + 1];
                data[i + 2] = shadingColours[colour + 2];
                data[i + 3] = 255;
            }
        }

        this.fieldContext.putImageData (this.fieldImage, 0, 0);
    }

    /// Strokes a curve of decay times, each scaled by `fraction`, shifted up by the pre-delay
    traceDecayCurve (ctx, area, fraction)
    {
        const preDelay = this.getPreDelaySeconds();
        ctx.beginPath();

        for (let i = 0; i < curvePoints; ++i)
        {
            const x = frequencyToX (area, this.curves.frequencies[i]);
            const y = timeToY (area, fraction * this.curves.decayTimes[i] + preDelay);
            i === 0 ? ctx.moveTo (x, y) : ctx.lineTo (x, y);
        }
    }

    drawDecayDisplay()
    {
        const view = this.decayView;
        const { ctx } = view;
        const area = this.getPlotArea (view);
        const { values } = this;
        ctx.clearRect (0, 0, view.width, view.height);

        if (this.fieldNeedsRedraw)
        {
            this.drawField();
            this.fieldNeedsRedraw = false;
        }

        ctx.imageSmoothingEnabled = true;
        ctx.drawImage (this.fieldCanvas, area.x, area.y, area.w, area.h);

        drawFrequencyGrid (ctx, area);

        ctx.font = "10px " + monoFont;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";

        for (let seconds = 0; seconds <= 8; ++seconds)
        {
            const y = Math.round (timeToY (area, seconds)) + 0.5;
            ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
            ctx.beginPath(); ctx.moveTo (area.x, y); ctx.lineTo (area.x + area.w, y); ctx.stroke();
            ctx.fillStyle = colours.faint;
            ctx.fillText (seconds + " s", area.x - 6, y);
        }

        // The two corner frequencies, and the decay times the low and mid handles set
        const xCrossover = frequencyToX (area, values.crossover);
        const xDamping = frequencyToX (area, values.damping * 1000);

        const drawDashedLine = (colour, x1, y1, x2, y2) =>
        {
            ctx.strokeStyle = colour + "99";
            ctx.beginPath(); ctx.moveTo (x1, y1); ctx.lineTo (x2, y2); ctx.stroke();
        };

        ctx.setLineDash ([3, 4]);
        ctx.lineWidth = 1;
        drawDashedLine (colours.low, xCrossover, area.y, xCrossover, area.y + area.h);
        drawDashedLine (colours.low, area.x, timeToY (area, values.rtLow), xCrossover, timeToY (area, values.rtLow));
        drawDashedLine (colours.mid, xCrossover, timeToY (area, values.rtMid), xDamping, timeToY (area, values.rtMid));
        drawDashedLine (colours.damping, xDamping, area.y, xDamping, area.y + area.h);
        ctx.setLineDash ([]);

        ctx.save();
        ctx.beginPath(); ctx.rect (area.x, area.y, area.w, area.h); ctx.clip();

        // The decay is exponential, so the -20 and -40dB contours are 1/3 and 2/3 of the RT60 curve
        for (const [fraction, label] of [[1 / 3, "\u221220 dB"], [2 / 3, "\u221240 dB"]])
        {
            this.traceDecayCurve (ctx, area, fraction);
            ctx.strokeStyle = "rgba(215, 221, 229, 0.22)";
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.font = "9px " + monoFont;
            ctx.fillStyle = "rgba(215, 221, 229, 0.4)";
            ctx.textAlign = "left";
            ctx.textBaseline = "bottom";
            ctx.fillText (label, area.x + 4, timeToY (area, fraction * this.curves.decayTimes[0] + this.getPreDelaySeconds()) - 3);
        }

        // The RT60 curve, where the tail has fallen by 60dB
        this.traceDecayCurve (ctx, area, 1);
        ctx.shadowColor = "rgba(160, 235, 255, 0.7)";
        ctx.shadowBlur = 8;
        ctx.strokeStyle = colours.text;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();

        const handles = this.getDecayHandles();
        const focusedHandle = view.activeHandle ?? view.hoverHandle;

        // When hovering away from the handles, show the decay time at the mouse's frequency
        if (view.hover && ! focusedHandle)
        {
            const { x, y } = view.hover;

            if (x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h)
            {
                const frequency = xToFrequency (area, x);
                const decayTime = getDecayTime (this.curves.lineFilters, frequency, this.sampleRate);
                const curveY = timeToY (area, decayTime + this.getPreDelaySeconds());

                ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
                ctx.lineWidth = 1;
                ctx.beginPath(); ctx.moveTo (x + 0.5, area.y); ctx.lineTo (x + 0.5, area.y + area.h); ctx.stroke();
                ctx.fillStyle = colours.text;
                ctx.beginPath(); ctx.arc (x, curveY, 3, 0, 2 * Math.PI); ctx.fill();
                drawTag (ctx, area, x, curveY, colours.dim, [formatFrequency (frequency), "RT60 " + decayTime.toFixed (2) + " s"]);
            }
        }

        for (const handle of handles)
            drawHandle (ctx, handle.x, handle.y, handle.colour, handle.id === focusedHandle);

        for (const handle of handles)
            drawTag (ctx, area, handle.x, handle.y, handle.colour, handle.getTag(), handle.id === "low");
    }

    //==============================================================================
    // The output EQ display

    getEQHandles()
    {
        const area = this.getPlotArea (this.eqView);

        return [1, 2].map (band =>
        {
            const freqName = "eq" + band + "Freq", gainName = "eq" + band + "Gain";

            return {
                id: "eq" + band, colour: colours["eq" + band], text: String (band), freqName, gainName,
                parameterNames: [freqName, gainName],
                x: frequencyToX (area, this.values[freqName]),
                y: dbToY (area, this.values[gainName]),
                drag: (x, y) => { this.setValue (freqName, xToFrequency (area, x)); this.setValue (gainName, yToDb (area, y)); }
            };
        });
    }

    drawEQDisplay()
    {
        const view = this.eqView;
        const { ctx } = view;
        const area = this.getPlotArea (view);
        const { curves } = this;
        ctx.clearRect (0, 0, view.width, view.height);
        ctx.fillStyle = colours.plot;
        ctx.fillRect (area.x, area.y, area.w, area.h);

        drawFrequencyGrid (ctx, area);

        ctx.font = "10px " + monoFont;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.lineWidth = 1;

        for (const db of [-15, 0, 15])
        {
            const y = Math.round (dbToY (area, db)) + 0.5;
            ctx.strokeStyle = db === 0 ? "rgba(255, 255, 255, 0.14)" : "rgba(255, 255, 255, 0.05)";
            ctx.beginPath(); ctx.moveTo (area.x, y); ctx.lineTo (area.x + area.w, y); ctx.stroke();
            ctx.fillStyle = colours.faint;
            ctx.fillText ((db > 0 ? "+" : db < 0 ? "\u2212" : "") + Math.abs (db), area.x - 6, y);
        }

        const zeroY = dbToY (area, 0);

        // Each band's own response, and a bar along the bottom showing the frequencies it can reach
        [[curves.eq1Db, colours.eq1, this.parameters.eq1Freq],
         [curves.eq2Db, colours.eq2, this.parameters.eq2Freq]].forEach (([response, colour, freqInfo], bandIndex) =>
        {
            const rangeY = area.y + area.h - 3 - bandIndex * 4;
            ctx.strokeStyle = colour + "55";
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo (frequencyToX (area, freqInfo.min), rangeY); ctx.lineTo (frequencyToX (area, freqInfo.max), rangeY); ctx.stroke();

            ctx.beginPath();
            ctx.moveTo (area.x, zeroY);

            for (let i = 0; i < curvePoints; ++i)
                ctx.lineTo (frequencyToX (area, curves.frequencies[i]), dbToY (area, response[i]));

            ctx.lineTo (area.x + area.w, zeroY);
            ctx.fillStyle = colour + "22";
            ctx.fill();
            ctx.strokeStyle = colour + "99";
            ctx.lineWidth = 1;
            ctx.stroke();
        });

        // The combined response
        ctx.beginPath();

        for (let i = 0; i < curvePoints; ++i)
        {
            const x = frequencyToX (area, curves.frequencies[i]);
            const y = dbToY (area, curves.eq1Db[i] + curves.eq2Db[i]);
            i === 0 ? ctx.moveTo (x, y) : ctx.lineTo (x, y);
        }

        ctx.strokeStyle = colours.text;
        ctx.lineWidth = 1.75;
        ctx.stroke();

        const focusedHandle = view.activeHandle ?? view.hoverHandle;

        for (const handle of this.getEQHandles())
        {
            drawHandle (ctx, handle.x, handle.y, handle.colour, handle.id === focusedHandle, handle.text);

            if (handle.id === focusedHandle)
                drawTag (ctx, area, handle.x, handle.y, handle.colour, [this.formatParameter (handle.freqName), this.formatParameter (handle.gainName)]);
        }
    }

    //==============================================================================
    /// Under the pre-delay slider: the dry signal, then the gap, then the start of the
    /// real wet impulse response
    drawEarlyResponse()
    {
        const view = this.earlyView;
        const { ctx } = view;
        const area = this.getPlotArea (view);
        ctx.clearRect (0, 0, view.width, view.height);

        const msToX = (ms) => area.x + area.w * ms / earlyWindowMs;
        const dbToHeight = (db) => area.h * clamp ((db + 42) / 42, 0, 1);
        const onsetMs = this.values.delay - builtInDelayMs;
        const response = this.curves.earlyResponse;
        const samplesPerMs = 0.001 * this.sampleRate;
        const wetGain = getWetGain (this.values.mix);

        ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
        ctx.fillRect (area.x, area.y, msToX (onsetMs) - area.x, area.h);

        // The peak level of each millisecond of the wet signal
        ctx.fillStyle = colours.wet;

        for (let ms = onsetMs; ms < earlyWindowMs; ++ms)
        {
            const first = Math.round ((ms - onsetMs) * samplesPerMs);
            const last = Math.min (response.length, Math.round ((ms - onsetMs + 1) * samplesPerMs));
            let peak = 0;

            for (let n = first; n < last; ++n)
                peak = Math.max (peak, Math.abs (response[n]));

            const height = dbToHeight (gainToDb (peak * wetGain));

            if (height > 0)
                ctx.fillRect (msToX (ms), area.y + area.h - height, Math.max (1, msToX (1) - area.x - 0.5), height);
        }

        const dryHeight = dbToHeight (gainToDb (getDryGain (this.values.mix)));
        ctx.fillStyle = colours.dry;
        ctx.fillRect (area.x, area.y + area.h - dryHeight, 2, dryHeight);

        ctx.strokeStyle = colours.line;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo (area.x, area.y + area.h + 0.5); ctx.lineTo (area.x + area.w, area.y + area.h + 0.5); ctx.stroke();

        ctx.font = "9px " + monoFont;
        ctx.fillStyle = colours.faint;
        ctx.textBaseline = "top";
        ctx.textAlign = "left";
        ctx.fillText ("0", area.x, area.y + area.h + 3);
        ctx.textAlign = "right";
        ctx.fillText (earlyWindowMs + " ms", area.x + area.w, area.y + area.h + 3);
    }

    /// Under the mix slider: the patch's dry and wet gain curves, which aren't a linear crossfade
    drawMixLaw()
    {
        const view = this.mixView;
        const { ctx } = view;
        const area = this.getPlotArea (view);
        ctx.clearRect (0, 0, view.width, view.height);

        const toX = (mix) => area.x + area.w * mix / 100;
        const toY = (gain) => area.y + area.h * (1 - gain / 1.05);
        const mix = this.values.mix;

        ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo (toX (mix) + 0.5, area.y); ctx.lineTo (toX (mix) + 0.5, area.y + area.h); ctx.stroke();

        for (const [name, colour, getGain] of [["dry", colours.dry, getDryGain], ["wet", colours.wet, getWetGain]])
        {
            ctx.beginPath();

            for (let i = 0; i <= 64; ++i)
            {
                const m = 100 * i / 64;
                i === 0 ? ctx.moveTo (toX (m), toY (getGain (m))) : ctx.lineTo (toX (m), toY (getGain (m)));
            }

            ctx.strokeStyle = colour;
            ctx.lineWidth = 1.5;
            ctx.stroke();

            const gain = getGain (mix);
            ctx.fillStyle = colour;
            ctx.beginPath(); ctx.arc (toX (mix), toY (gain), 3.5, 0, 2 * Math.PI); ctx.fill();

            // Label each curve at whichever end is further from the current setting, so they never collide
            const labelAtLeft = mix > 50;
            const labelY = toY (getGain (labelAtLeft ? 0 : 100)) + (name === "dry" ? 9 : -9);
            const text = name + " " + (gain > 0.0001 ? gainToDb (gain).toFixed (1).replace ("-", "\u2212") + " dB" : "\u2212\u221e dB");

            ctx.font = "9px " + monoFont;
            ctx.textBaseline = "middle";
            ctx.textAlign = labelAtLeft ? "left" : "right";
            ctx.fillText (text, labelAtLeft ? area.x + 2 : area.x + area.w - 2, clamp (labelY, area.y + 5, area.y + area.h - 5));
        }
    }

    //==============================================================================
    getHTML()
    {
        const scrub = (name) => `<span class="scrub" data-param="${name}" role="slider" tabindex="0" aria-label="${defaultParameters[name].label}"></span>`;
        const slider = (name) => `<div class="slider" data-param="${name}" role="slider" tabindex="0" aria-label="${defaultParameters[name].label}">
                                      <div class="track"></div><div class="fill"></div><div class="thumb"></div>
                                  </div>`;

        return `
<style>
    :host {
        display: block;
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: ${colours.background};
        color: ${colours.text};
        font-family: system-ui, -apple-system, "Helvetica Neue", sans-serif;
        user-select: none;
        -webkit-user-select: none;
    }

    * { box-sizing: border-box; }

    .zita {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        transform-origin: 0 0;
        padding: 8px;
        display: grid;
        grid-template-columns: minmax(0, 1fr) 250px;
        grid-template-rows: 40px minmax(0, 1fr) minmax(130px, 0.4fr);
        gap: 8px;
    }

    header { grid-column: 1 / 3; display: flex; align-items: center; gap: 14px; padding: 0 6px; white-space: nowrap; }
    .title { font-size: 15px; font-weight: 600; letter-spacing: 0.22em; }
    .subtitle { font-size: 11px; color: ${colours.dim}; overflow: hidden; text-overflow: ellipsis; }
    .spacer { flex: 1; }

    .meter { display: flex; align-items: center; gap: 6px; font-size: 10px; color: ${colours.dim}; letter-spacing: 0.1em; }
    .meter-bar { width: 110px; height: 6px; background: ${colours.plot}; border: 1px solid ${colours.line}; border-radius: 3px; overflow: hidden; }
    .meter-fill {
        height: 100%;
        width: 100%;
        background: linear-gradient(90deg, #2f7f95, ${colours.wet} 75%, #ffe08a 92%, ${colours.damping});
        clip-path: inset(0 calc(100% * (1 - var(--level, 0))) 0 0);
    }

    .panel { position: relative; background: ${colours.panel}; border: 1px solid ${colours.line}; border-radius: 4px; overflow: hidden; min-height: 0; }
    .panel-title { font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; color: ${colours.dim}; }
    .plot .panel-title { position: absolute; top: 9px; left: 44px; pointer-events: none; }
    .plot .panel-hint {
        position: absolute;
        top: 9px;
        left: 150px;
        right: 14px;
        text-align: right;
        font-size: 10px;
        color: ${colours.faint};
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
    }
    .panel-note { color: ${colours.faint}; text-transform: none; letter-spacing: 0; }

    canvas { display: block; width: 100%; height: 100%; }

    aside { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
    aside .panel { padding: 9px 12px; }
    aside .panel.grow { flex: 1; display: flex; flex-direction: column; }
    aside .panel.grow > * { flex-shrink: 0; }
    aside .panel.grow canvas { flex: 1 1 0; min-height: 44px; margin-top: 6px; }

    .row { display: flex; align-items: center; height: 21px; font-size: 12px; }
    .row .label { flex: 1; color: ${colours.dim}; }
    .chip { width: 8px; height: 8px; border-radius: 50%; margin-right: 8px; flex-shrink: 0; }

    .scrub {
        font-family: ${monoFont};
        font-size: 12px;
        min-width: 70px;
        text-align: right;
        cursor: ns-resize;
        padding: 1px 4px;
        border-radius: 3px;
        outline: none;
    }

    .scrub:hover { background: #1b212b; }
    .scrub:focus-visible, .slider:focus-visible { box-shadow: 0 0 0 1px ${colours.mid}; }

    .heading-row { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 6px; }
    .heading-row .value { font-family: ${monoFont}; font-size: 12px; }

    .slider { position: relative; height: 16px; cursor: ew-resize; border-radius: 3px; outline: none; --position: 0; }
    .slider .track { position: absolute; left: 0; right: 0; top: 7px; height: 2px; background: ${colours.line}; border-radius: 1px; }
    .slider .fill { position: absolute; left: 0; top: 7px; height: 2px; width: calc(100% * var(--position)); background: ${colours.wet}; border-radius: 1px; }
    .slider .thumb {
        position: absolute;
        top: 2px;
        left: calc(100% * var(--position));
        width: 12px;
        height: 12px;
        margin-left: -6px;
        border-radius: 50%;
        background: ${colours.text};
        box-shadow: 0 0 0 3px ${colours.panel};
    }

    .slider-ends { display: flex; justify-content: space-between; font-size: 9px; letter-spacing: 0.12em; color: ${colours.faint}; margin-top: 2px; }

    .eq-values { display: grid; grid-template-columns: auto 1fr 1fr; align-items: center; row-gap: 4px; margin-top: 8px; font-size: 12px; }
    .eq-values .band { display: flex; align-items: center; color: ${colours.dim}; padding-right: 6px; }
</style>

<div class="zita">
    <header>
        <span class="title">ZITA REVERB</span>
        <span class="subtitle">after zita-rev1 by Fons Adriaensen</span>
        <span class="spacer"></span>
        <div class="meter">IN  <div class="meter-bar"><div class="meter-fill" id="meter-in"></div></div></div>
        <div class="meter">OUT <div class="meter-bar"><div class="meter-fill" id="meter-out"></div></div></div>
    </header>

    <section class="panel plot">
        <canvas id="decay-canvas" role="img" aria-label="Decay time against frequency"></canvas>
        <span class="panel-title">Decay time</span>
        <span class="panel-hint">shading = level left in the tail, down to \u221260 dB at the curve \u00b7 shift = fine \u00b7 double-click = reset</span>
    </section>

    <aside>
        <div class="panel">
            <div class="panel-title" style="margin-bottom: 4px">Reverb time</div>
            <div class="row"><i class="chip" style="background: ${colours.low}"></i><span class="label">Low RT60</span>${scrub ("rtLow")}</div>
            <div class="row"><i class="chip" style="background: ${colours.low}; opacity: 0.55"></i><span class="label">Crossover</span>${scrub ("crossover")}</div>
            <div class="row"><i class="chip" style="background: ${colours.mid}"></i><span class="label">Mid RT60</span>${scrub ("rtMid")}</div>
            <div class="row"><i class="chip" style="background: ${colours.damping}"></i><span class="label">HF Damping</span>${scrub ("damping")}</div>
        </div>

        <div class="panel grow">
            <div class="heading-row"><span class="panel-title">Pre-delay</span><span class="value" data-value="delay"></span></div>
            ${slider ("delay")}
            <canvas id="early-canvas" role="img" aria-label="The start of the impulse response"></canvas>
        </div>

        <div class="panel grow">
            <div class="heading-row"><span class="panel-title">Mix</span><span class="value" data-value="mix"></span></div>
            ${slider ("mix")}
            <div class="slider-ends"><span>DRY</span><span>WET</span></div>
            <canvas id="mix-canvas" role="img" aria-label="Dry and wet gain against mix"></canvas>
        </div>
    </aside>

    <section class="panel plot">
        <canvas id="eq-canvas" role="img" aria-label="Output EQ response"></canvas>
        <span class="panel-title">Output EQ <span class="panel-note">\u2014 after the mix, so it shapes dry and wet</span></span>
    </section>

    <aside>
        <div class="panel" style="flex: 1">
            <div class="panel-title">Output EQ</div>
            <div class="eq-values">
                <span class="band"><i class="chip" style="background: ${colours.eq1}"></i>EQ 1</span>
                ${scrub ("eq1Freq")}
                ${scrub ("eq1Gain")}
                <span class="band"><i class="chip" style="background: ${colours.eq2}"></i>EQ 2</span>
                ${scrub ("eq2Freq")}
                ${scrub ("eq2Gain")}
            </div>
        </div>
    </aside>
</div>`;
    }
}

//==============================================================================
export default function createPatchView (patchConnection)
{
    const customElementName = "zita-reverb-view";

    if (! window.customElements.get (customElementName))
        window.customElements.define (customElementName, ZitaReverbView);

    return new (window.customElements.get (customElementName)) (patchConnection);
}
