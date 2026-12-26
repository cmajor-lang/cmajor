# Vendored NeuralAmpModelerCore

A partial copy of https://github.com/sdatkinson/NeuralAmpModelerCore (MIT, see LICENSE), used as
the reference implementation by `../testLayers.cmajtest`.

- NeuralAmpModelerCore: commit `91d7a1391d01f7081c055560393658828ba825ce` (2026-12-07, v0.6.1)
  - `NAM/`, `LICENSE`, `README.md`, `Dependencies/nlohmann/json.hpp`
  - `example_models/lstm.nam`
- Eigen: commit `bc3b39870ecb690a623a3f49149a358b95c5781d` (NAM's submodule pin, 3.5-dev)
  - `Eigen/`, `COPYING.*`, and only `unsupported/Eigen/FFT` + `unsupported/Eigen/src/FFT` (used by `NAM/linear.cpp`)

`AudioDSPTools` isn't needed by the NAM core sources.

## Local changes

These make `SetSlimmableSize()` on a `ContainerModel` allocation-free, so that it can be called from
the audio thread (as `../namTest.cpp` does from `advance()`, which debug builds of `cmaj` check for
allocations). Re-apply them after updating, unless upstream has fixed this:

- `NAM/container.cpp`: `ContainerModel::Reset()` resets every submodel, not just the active one, so
  that each allocates its buffers there, rather than in the `Reset()` that `SetSlimmableSize()` does
  when it switches submodel.
- `NAM/dsp.h`, `NAM/dsp.cpp`: `DSP::prewarm()` keeps its scratch buffers as members instead of
  allocating new ones on every call.

To update: copy the same files from a newer checkout, delete `../tests/*/*/expectedOutput-out.wav`, and
run `cmaj test testLayers.cmajtest --singleThread` so that the NAM runs rewrite the reference outputs
before the Cmajor patches are compared with them.
