# ModelledAmp

An example of using a [Neural Amp Modeler](https://www.neuralampmodeler.com) (NAM) model in a Cmajor patch: a guitar amp head built around a NAM model, with gain, tone, spring reverb and master controls.

The model is `A2.nam` from NeuralAmpModelerCore's example models, https://github.com/sdatkinson/NeuralAmpModelerCore/tree/main/example_models (MIT licence, copyright 2023 Steven Atkinson: see `A2.nam.LICENSE`). It was converted with this command, from the `cmajor` folder:

    tools/nam/namToCmajor.py --outputDir examples/patches/ModelledAmp examples/patches/ModelledAmp/A2.nam

To use a different model, convert its `.nam` file the same way: the wrapper only needs the `Model` graph that the converter generates.

`nam.cmajor` and `model.cmajor` are the converter's output and are left unedited, so they can be regenerated.
`ModelledAmp.cmajor` wraps the model's `Model` graph with the controls, and `ModelledAmp.cmajorpatch` selects it with `mainProcessor`:

    in -> Gain -> [NAM model @ 48kHz] --------------------> Bass / Middle / Treble -> Master -> out
                                     \-> spring reverb -/

- **Gain** (-20 to +20 dB): input level into the model, which sets how hard it's driven
- **Bass / Middle / Treble** (0 to 10, flat at 5): low shelf at 150 Hz (±20 dB), bell at 425 Hz (±15 dB, wider when cutting), high shelf at 1.8 kHz (±10 dB)
- **Reverb** (0 to 10): level of the spring reverb return (`SpringReverb.cmajor`), mixed in before the tone stack. 10 is roughly as loud as the dry signal. At 0, once the return has faded out, the springs stop running (saving their CPU) and are cleared, so turning the reverb back up starts from an empty tank
- **Master** (-40 to +12 dB): output level
- **Bypass**: crossfades to the unprocessed input over 20ms

`ui/index.js` is the GUI: a 1960s-style amp head drawn with CSS and inline SVG (no image files), with the Cmajor logo (`ui/logo.js`) on its plate. Its knobs have numbered skirts that turn under a fixed index line, like Gibson's combo amps of the time. Drag a knob up or down (Shift for finer control), scroll over it, or use the arrow keys, and double-click it to reset it. While the mouse is over a knob, its label shows the actual value. Click the POWER light (or press Space while it has the focus) to bypass the amp: the light goes out.

The reverb is two springs (35 and 42ms, chirping up to 4.3 and 3.8kHz), using the dispersive allpass model of Välimäki, Parker and Abel, "Parametric Spring Reverberation Effect" (JAES 2010).

`tests/ModelledAmp.cmajtest` checks the reverb's behaviour as its amount is turned down and up (including that it's silent and empty after being at 0), the tone stack's gains, the bypass, and the whole amp at 44.1kHz. Run it with `cmaj test tests/ModelledAmp.cmajtest`.

If the converter is rerun, it also writes a `model.cmajorpatch`, which can be deleted.
