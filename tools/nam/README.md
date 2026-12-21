# NAM → Cmajor

Converts [Neural Amp Modeler](https://github.com/sdatkinson/NeuralAmpModelerCore) `.nam` models into
Cmajor patches.

```bash
tools/nam/namToCmajor.py model.nam --outputDir MyAmp --name MyAmp
cmaj play MyAmp/model.cmajorpatch
```

The patch is a graph of the layer processors in `patchTemplate/nam.cmajor` (copied into the patch), with
the model's weights as constants in `model.cmajor`.

Options:

- `--exactTanh`: use exact `tanh`/`sigmoid`. By default NAM's fast approximations are used, as in the
  NAM plugin (`enable_fast_tanh()`). In Cmajor they are also about 25× faster. A standard WaveNet needs
  about 4% of a core (M1 Max) with fast tanh, and a whole core with exact tanh.
- `--noPrewarm`: don't start from NAM's prewarmed state (NAM's `Reset()` prewarms by default).
- `--slimmableSize <0..1|lite|full>`: which submodel of a `SlimmableContainer` to convert, as NAM's
  `SetSlimmableSize()` would choose it (default: `full`). For A2 models, `lite` gives A2-Lite and `full` A2-Full.
- `--switchable`: convert every submodel of a `SlimmableContainer`, and choose between them at run time
  with a `modelSize` parameter (see below). `--slimmableSize` then sets its initial value.
- `--useFloat64`: generate a float64 model.
- `--noResampling`: run the model at the host's rate. By default, the model runs at the rate it was
  trained at (the `.nam` file's `sample_rate`, usually 48 kHz), and its input and output are
  resampled to and from the host's rate with a sinc filter. This adds about 33 frames of latency at
  44.1 kHz. At the model's own rate there is no resampling and no extra latency. Models that don't
  give a rate always run at the host's rate.

## Supported

| NAM architecture | Cmajor |
|---|---|
| `LSTM` | `Lstm` cells + `Dense` head |
| `WaveNet` (A1 and A2: gating/blending, FiLM, groups, bottleneck, layer/head 1x1s, post-stack head, `condition_dsp`) | `Conv1x1` rechannel, `WaveNetLayer`s, `Conv1d` head rechannel, `Scale`, post-stack `Activation` + `Conv1d` |
| `ConvNet` | `Conv1d` + `BatchNorm` + `Activation` blocks, `Conv1x1` head |
| `Linear` (IR) | `Linear` (`std::convolution::ZeroLatencyProcessor`) |
| `Sequential` | the child models in series |
| `SlimmableContainer` | the chosen submodel, or all of them with `--switchable` |
| slimmable `WaveNet` | full size only |

Every activation NAM supports, including PReLU, LeakyReLU and LeakyHardtanh with their parameters, is
available through `nam::ActivationConfig`.

## Limitations

- No input/output level or loudness normalisation yet.
- Slimmable WaveNets can't be slimmed.
- A switchable `SlimmableContainer` can't contain `Linear` models, which can't be reset yet.

## Switchable models

With `--switchable`, each submodel of a `SlimmableContainer` becomes a graph of its own (for A2,
`<Name>LiteModel` and `<Name>FullModel`), and a generated processor owns them as nodes. When the
container is the whole model, as for A2, that processor is `<Name>Model`; a container inside another
model (e.g. a `Sequential`) becomes a switch processor node in the model's graph. It advances only
the chosen submodel, so the inactive one costs nothing. The main graph gets an
`input event float32 modelSize` parameter, which picks a submodel as NAM's `SetSlimmableSize()`
does. A two-submodel container like A2 shows it as a Lite/Full choice (0 or 1). As in NAM, a newly
chosen submodel restarts from its prewarmed state, so the switch is a hard cut.

## Tests

`tests/integration_tests/nam/` compares every layer with NeuralAmpModelerCore's C++. See
`generatePatches.py` there for the list of cases.
