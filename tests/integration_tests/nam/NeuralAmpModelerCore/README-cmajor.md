# Vendored NeuralAmpModelerCore

A partial copy of https://github.com/sdatkinson/NeuralAmpModelerCore (MIT, see LICENSE), used as
the reference implementation by `../testLayers.cmajtest`.

- NeuralAmpModelerCore: commit `91d7a1391d01f7081c055560393658828ba825ce` (2026-12-07, v0.6.1)
  - `NAM/`, `LICENSE`, `README.md`, `Dependencies/nlohmann/json.hpp`
  - `example_models/lstm.nam`
- Eigen: commit `bc3b39870ecb690a623a3f49149a358b95c5781d` (NAM's submodule pin, 3.5-dev)
  - `Eigen/`, `COPYING.*`, and only `unsupported/Eigen/FFT` + `unsupported/Eigen/src/FFT` (used by `NAM/linear.cpp`)

`AudioDSPTools` isn't needed by the NAM core sources.

To update: copy the same files from a newer checkout, delete `../tests/*/*/expectedOutput-out.wav`, and
run `cmaj test testLayers.cmajtest --singleThread` so that the NAM runs rewrite the reference outputs
before the Cmajor patches are compared with them.
