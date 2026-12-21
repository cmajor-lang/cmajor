# Machine Learning Tools in Cmajor

Cmajor makes a great platform for high-performance execution (inference) of real-time machine learning tasks. ML inference involves a lot of matrix operators, and the Cmajor JIT engine can do a great job of vectorising that kind of code. In most cases it equals or outperforms equivalent C++ code by taking advantage of processor-specific SIMD extensions where available, and is real-time safe by design.

Two commonly used ML model formats for audio tasks are [Neural Amp Modeler](https://www.neuralampmodeler.com) and [ONNX](https://onnx.ai/), and we provide tools to convert these models directly into pure Cmajor code. We also provide a converter for RTNeural models.

Other ML frameworks such as Pytorch or Tensorflow provide conversion tools to/from ONNX, so ONNX can be used as an intermediate format when converting other models to Cmajor.

-------------------------------------------------------------------

## Neural Amp Modeler

[Neural Amp Modeler](https://www.neuralampmodeler.com) (NAM) is a popular way of capturing guitar amps, pedals and cabinets as neural network models. Its `.nam` files hold both a model's architecture and its weights, and can be converted into Cmajor patches whose output matches [NeuralAmpModelerCore](https://github.com/sdatkinson/NeuralAmpModelerCore), the C++ library used by the NAM plugin.

### Using the NAM to Cmajor Python script

You can run `cmajor/tools/nam/namToCmajor.py` to do the conversion, with arguments:

```
    <model>                  The .nam file to convert
    --outputDir <folder>     Specifies a folder into which the generated patch will be written
    --name <name>            Optional name for the generated graph and patch - defaults to "Model"
    --exactTanh              Use exact tanh and sigmoid functions, rather than NAM's fast approximations
    --noPrewarm              Don't start from a prewarmed state
    --slimmableSize <size>   For slimmable models, the size of the submodel to convert: 0 to 1, or 'lite' or 'full'
                             (default: full). With --switchable, the initial size
    --switchable             Convert every submodel of a slimmable model, and choose between them at run time
    --useFloat64             By default we use float32, but this changes the generated model to float64
    --noResampling           Run the model at the host's sample rate, rather than the rate it was trained at

  If no outputDir argument is supplied, the model's Cmajor graph is printed.
```

e.g.

```shell
namToCmajor.py "path/to/your/model.nam" --outputDir "path/to/output/patch" --name MyAmp
cmaj play "path/to/output/patch/model.cmajorpatch"
```

This will generate the following files in the given directory:

- `model.cmajor` - Contains the model's graph and its weights

- `nam.cmajor` - Contains the processors that implement NAM's layers and activations

- `model.cmajorpatch` - The patch's manifest, which links to the other files

The generated graph has a mono input and output stream (`float<1>`), so it can be used directly as an effect, or as a node in a larger graph.

### Sample rates and accuracy

A NAM model is trained at a particular sample rate (usually 48kHz), which is stored in the `.nam` file. By default the generated graph runs the model at that rate, and resamples its input and output to and from the host's rate with a high-quality sinc filter. When the host runs at the model's own rate, no resampling is done. Resampling adds a little latency, which the patch reports to the host. If you'd rather run the model at the host's rate, pass `--noResampling`. Models that don't specify a rate always run at the host's rate.

Like the NAM plugin, the generated code uses NAM's fast approximations of `tanh` and `sigmoid` by default. These are much faster than the exact functions, and are what most models are used with. `--exactTanh` uses the exact versions instead, at a much greater CPU cost.

### Supported models

We currently support the following NAM architectures:

- `WaveNet` (including the A1 and A2 variants), `LSTM`, `ConvNet` and `Linear` (impulse response) models

- `Sequential` models, whose submodels are run in series

- `SlimmableContainer` models, such as A2, whose A2-Lite and A2-Full submodels trade accuracy for CPU. The submodel is chosen at conversion time by `--slimmableSize`, or with `--switchable`, all of them are converted and a `modelSize` parameter (shown as a Lite/Full choice for A2) chooses which one runs. As in NAM, a newly chosen submodel restarts from its prewarmed state.

- All of NAM's activations, including `PReLU`, `LeakyReLU` and `LeakyHardtanh`

Input and output level calibration and loudness normalisation from the `.nam` file's metadata aren't applied yet, so you may need to adjust the generated patch's gain.

### Example

The [ModelledAmp](https://github.com/cmajor-lang/cmajor/tree/main/examples/patches/ModelledAmp) example patch shows how to build a complete effect around a converted model: it wraps the generated graph with gain, tone and reverb controls and a custom GUI.

----------------------------------------------------------

## ONNX

The [ONNX](https://onnx.ai/) Intermediate Representation (IR) is a common format used for exchanging ML models. An ONNX IR file includes not only the model's architecture but also its weights and other metadata.

### ONNX Operators

ONNX operators provide a standardised way to represent these operations, regardless of the deep learning framework used to define or train the model. This means that if you have a neural network model built in one framework (e.g. PyTorch or TensorFlow) and you want to run it on a different platform or framework, you can use ONNX to convert and execute the model seamlessly with Cmajor.

### Using the ONNX to Cmajor Python script

You can run `cmajor/tools/onnx/onnxToCmajor.py` to do the conversion. Command-line options are:

```
    --model <file>       Specifies the ONNX model file to convert
    --patchDir <folder>  Specifies a folder into which the generated patch will be written

  If no patchDir argument is supplied, the output will be a single Cmajor file.
```

To run this script, options are given as:

```shell
onnxToCmajor.py --model "path/to/your/model.onnx" --patchDir "path/to/output/patch"
```

This will generate the following files in the given directory:

- `model.cmajor` - Contains all the nodes, connections and weights to describe the model

- `onnx.cmajor` - Contains definitions of the ONNX operators required by the model

- `model.cmajorpatch` - As with all cmajor manifest files, this describes the patch's properties and contains links to the other files in the patch

### Currently supported ONNX Operators:

The ONNX format contains a huge number of operators. Cmajor supports a subset of the more commonly used ones, which will grow over time:

`Tanh`, `Reshape`, `MatMul`, `Gemm`, `Add`, `Unsqueeze`, `Squeeze`, `Conv`, `GRU`, `Pad`, `Transpose`, `Constant`, `LSTM`, `Slice`, `Gather`, `Concat`

-------------------------------------------------------------------

## RTNeural

[RTNeural](https://github.com/jatinchowdhury18/RTNeural) is a C++ ML framework aimed at more real-time tasks.

You can run `cmajor/tools/rtneural/rtneuralToCmajor.py` to perform the conversion, with arguments:

```
    --model <file>       Specifies the RTNeural model file to convert
    --patchDir <folder>  Specifies a folder into which the generated patch will be written
    --name <name>        Optional name for the model - defaults to "Model"
    --useFloat64         By default we use float32, but this changes the generated model to float64

  If no patchDir argument is supplied, the output will be a single Cmajor file.
```

e.g.

```shell
rtneuralToCmajor.py --model "path/to/your/model.json" --patchDir "path/to/output/patch"
```

### Supported Operators

We currently support the following RTNeural features:

- Layers: `Dense`, `conv1d`, `conv2d`, `GRU`, `PReLU`, `BatchNorm1D`, `BatchNorm2D`, `LSTM`

- Activations: `tanh`, `ReLU`, `Sigmoid`, `Softmax`, `ELu`, `PReLU`
