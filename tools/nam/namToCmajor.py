#!/usr/bin/env python3

#
#     ,ad888ba,                              88
#    d8"'    "8b
#   d8            88,dba,,adba,   ,aPP8A.A8  88     The Cmajor Toolkit
#   Y8,           88    88    88  88     88  88
#    Y8a.   .a8P  88    88    88  88,   ,88  88     (C)2026 Cmajor Software Ltd
#     '"Y888Y"'   88    88    88  '"8bbP"Y8  88     https://cmajor.dev
#                                           ,88
#                                        888P"
#
#  The Cmajor project is subject to commercial or open-source licensing.
#  You may use it under the terms of the GPLv3 (see www.gnu.org/licenses), or
#  visit https://cmajor.dev to learn about our commercial licence options.
#
#  CMAJOR IS PROVIDED "AS IS" WITHOUT ANY WARRANTY, AND ALL WARRANTIES, WHETHER
#  EXPRESSED OR IMPLIED, INCLUDING MERCHANTABILITY AND FITNESS FOR PURPOSE, ARE
#  DISCLAIMED.

"""
Converts a Neural Amp Modeler (.nam) model into a Cmajor patch, built as a graph
of the layer processors in patchTemplate/nam.cmajor.

Supported architectures: LSTM, WaveNet (including condition_dsp, gating, FiLM, grouped
convolutions, bottlenecks, 1x1s, the post-stack head, and slimmable WaveNets at full size),
ConvNet, Linear, Sequential and SlimmableContainer.

A SlimmableContainer (e.g. A2, whose submodels are A2-Lite and A2-Full) is normally converted at
the size given by --slimmableSize. With --switchable, all of its submodels are converted, each as
a graph of its own, and a generated processor runs the one chosen by a modelSize event.

Prewarm: NAM runs silence through a model in Reset(), so that it starts from a settled
state. For the convolutional models that state is each convolution's history being full of
the (constant) input it sees during silence, so this script works out those values with a
forward pass of a constant input, and passes them to the layers. An LSTM's first cell
prewarms itself in its init(); this script settles the deeper ones.
"""

import argparse, json, math, os, shutil, sys

patchTemplateDir = os.path.join (os.path.dirname (os.path.abspath (__file__)), "patchTemplate")


class Weights:
    """Hands out the model's flat weight list in the order NAM's loaders consume it."""

    def __init__ (self, values):
        self.values = values
        self.pos = 0

    def take (self, count):
        if self.pos + count > len (self.values):
            raise ValueError (f"Model has too few weights: needed {self.pos + count}, found {len (self.values)}")

        result = self.values[self.pos : self.pos + count]
        self.pos += count
        return result

    def takeMatrix (self, rows, cols):
        flat = self.take (rows * cols)
        return [flat[r * cols : (r + 1) * cols] for r in range (rows)]

    def checkAllUsed (self):
        if self.pos != len (self.values):
            raise ValueError (f"Model has {len (self.values) - self.pos} unused weights")


#==============================================================================
# Constant-input evaluation of NAM's building blocks, used to work out prewarm states.
# A convolution of a constant input is just its kernel taps summed, applied to that input.

def unpackConv (weights, inChannels, outChannels, kernelSize, groups, hasBias):
    """Reads a Conv1D/Conv1x1's weights (NAM order) into (summed [out][in] matrix, bias)."""
    inPerGroup, outPerGroup = inChannels // groups, outChannels // groups
    matrix = [[0.0] * inChannels for _ in range (outChannels)]
    p = 0

    for o in range (outChannels):
        firstInput = (o // outPerGroup) * inPerGroup

        for j in range (inPerGroup):
            for k in range (kernelSize):
                matrix[o][firstInput + j] += weights[p]
                p += 1

    bias = weights[p : p + outChannels] if hasBias else [0.0] * outChannels
    return matrix, bias

def convNumWeights (inChannels, outChannels, kernelSize, groups, hasBias):
    return outChannels * (inChannels // groups) * kernelSize + (outChannels if hasBias else 0)

def applyConv (conv, x):
    matrix, bias = conv
    return [sum (w * v for w, v in zip (row, x)) + b for row, b in zip (matrix, bias)]

def applyFiLM (conv, x, condition, shift):
    scaleShift = applyConv (conv, condition)
    n = len (x)
    return [x[i] * scaleShift[i] + (scaleShift[n + i] if shift else 0.0) for i in range (n)]

def fastTanh (x):
    ax = abs (x)
    x2 = x * x
    return (x * (2.45550750702956 + 2.45550750702956 * ax + (0.893229853513558 + 0.821226666969744 * ax) * x2)
            / (2.44506634652299 + (2.44506634652299 + x2) * abs (x + 0.814642734961073 * x * ax)))

def sigmoid (x):
    return 1.0 / (1.0 + math.exp (-x)) if x > -80 else 0.0

def applyActivation (activation, x):
    fn, params, slopes = activation["function"], activation["params"], activation["slopes"]

    def f (v, i):
        match fn:
            case "identity":        return v
            case "tanh":            return math.tanh (v)
            case "fastTanh":        return fastTanh (v)
            case "hardTanh":        return max (min (v, 1.0), -1.0)
            case "leakyHardTanh":
                minValue, maxValue, minSlope, maxSlope = params[1:]
                if v < minValue: return (v - minValue) * minSlope + minValue
                if v > maxValue: return (v - maxValue) * maxSlope + maxValue
                return v
            case "relu":            return max (v, 0.0)
            case "leakyRelu":       return v if v > 0 else v * params[0]
            case "prelu":           return v if v > 0 else v * slopes[i % len (slopes)]
            case "sigmoid":         return sigmoid (v)
            case "fastSigmoid":     return 0.5 * (fastTanh (v * 0.5) + 1.0)
            case "silu":            return v * sigmoid (v)
            case "hardSwish":       return v * max (min (v + 3.0, 6.0), 0.0) / 6.0
            case "softsign":        return v / (1.0 + abs (v))

        raise ValueError (f"Unknown activation {fn}")

    return [f (v, i) for i, v in enumerate (x)]


#==============================================================================
class GraphScope:
    """The nodes, connections and constants of one generated graph."""

    def __init__ (self):
        self.nodes = []
        self.connections = []
        self.initialisers = []
        self.usedNames = set()
        self.nodeNames = set()
        self.resettableNodes = []
        self.switchNodes = []
        self.hasLinear = False

    def connectionLines (self):
        # A node's main stream endpoints are named, as some processors also have a reset event
        def endpoint (name, defaultEndpoint):
            return name + defaultEndpoint if name in self.nodeNames else name

        return [f"        {endpoint (s, '.out')} -> {endpoint (d, '.in')};" for s, d in self.connections]

class Generator:
    def __init__ (self, elementType, options):
        self.elementType = elementType
        self.elementSuffix = "f" if elementType == "float" else ""
        self.options = options
        self.ioBlock = []
        self.modelScope = GraphScope()
        self.scope = self.modelScope
        self.declarations = []
        self.switchLabels = []
        self.modelIsSwitch = False

    def newName (self, name):
        assert name not in self.scope.usedNames
        self.scope.usedNames.add (name)
        return name

    def addNode (self, name, processor, args):
        self.addNodeDeclaration (name, f"n::layer::{processor} ({', '.join (str (a) for a in args)})")

        if processor in ("Conv1d", "WaveNetLayer", "Lstm"):
            self.scope.resettableNodes.append (name)

        if processor == "Linear":
            self.scope.hasLinear = True

        return name

    def addNodeDeclaration (self, name, declaration):
        self.scope.nodes.append (f"        {name} = {declaration};")
        self.scope.nodeNames.add (name)

    def connect (self, source, dest):
        self.scope.connections.append ((source, dest))

    def addInitialiser (self, name, data):
        self.scope.initialisers.append (f"    let {name} = {self.arrayType (data)} {self.arrayValue (data)};")
        return name

    def graphSource (self, name, ioBlock, scope):
        lines = [f"graph {name}", "{"] + ioBlock + ["", f"    namespace n = nam ({self.elementType});", "",
                 "    node", "    {"] + scope.nodes + ["    }", "", "    connection", "    {"] + scope.connectionLines() + ["    }"]

        if scope.initialisers:
            lines += [""] + scope.initialisers

        return "\n".join (lines + ["}"])

    def switchSource (self, name, submodels, maxValues, initial, inChannels, outChannels):
        """A processor that owns the (node name, graph name) submodels as nodes, and runs the one
           that maxValues and its modelSize event choose."""
        last = len (submodels) - 1

        def branches (body):
            result = []

            for i, (node, _) in enumerate (submodels):
                keyword = "if" if i == 0 else "else if"
                condition = f"{keyword} (active == {i})" if i < last else "else"
                statements = [f"                {l}" for l in body (node)]

                if len (statements) == 1:
                    result += [f"            {condition}"] + statements
                else:
                    result += [f"            {condition}", "            {"] + statements + ["            }"]

            return result

        lines = [f"/// Runs one of the submodels of a NAM SlimmableContainer, chosen by modelSize: the first",
                 f"/// whose max_value is above it, or else the last. A newly chosen submodel is reset to its",
                 f"/// prewarmed state, as nam::container::ContainerModel::SetSlimmableSize() does.",
                 f"processor {name}", "{",
                 f"    input stream {self.elementType}<{inChannels}> in;",
                 f"    output stream {self.elementType}<{outChannels}> out;",
                 f"    input event float32 modelSize;", ""]

        lines += [f"    node {node} = {graph};" for node, graph in submodels]
        lines += ["", f"    int active = {initial}, requested = {initial};", "",
                  "    event modelSize (float32 size)", "    {"]

        for i in range (last):
            lines.append (f"        {'if' if i == 0 else 'else if'} (size < {repr (float (maxValues[i]))}f) requested = {i};")

        lines += [f"        else requested = {last};", "    }", "",
                  "    void main()", "    {", "        loop", "        {",
                  "            if (requested != active)", "            {",
                  "                active = requested;", ""]

        lines += ["    " + l for l in branches (lambda node: [f"{node}.reset <- void;"])]
        lines += ["            }", ""]
        lines += branches (lambda node: [f"{node}.in <- in;", f"{node}.advance();", f"out <- {node}.out;"])
        lines += ["", "            advance();", "        }", "    }", "}"]

        return "\n".join (lines)

    def arrayType (self, data):
        dimensions = []
        nonUnitDimension = False

        while isinstance (data, list):
            nonUnitDimension = nonUnitDimension or len (data) > 1
            dimensions.append (str (len (data)))
            data = data[0]

        # Arrays of a single element are written as a scalar, which can be passed to an array parameter
        if not nonUnitDimension:
            return self.elementType

        return f"{self.elementType}[{','.join (dimensions)}]"

    def number (self, value):
        return repr (float (value)) + self.elementSuffix

    def arrayValue (self, data):
        if not isinstance (data, list):
            return self.number (data)

        return "(" + ", ".join (self.arrayValue (i) for i in data) + ")"

    def boolean (self, b):
        return "true" if b else "false"

    #==============================================================================
    def parseActivation (self, json, numChannels):
        """Turns a NAM activation config (a name, or an object with parameters) into a dict
           holding its nam::ActivationFunction name, ActivationConfig parameters and PReLU slopes."""
        if isinstance (json, dict):
            name = json["type"]
        else:
            name = json

        functions = { "": "identity", "Tanh": "tanh", "Fasttanh": "fastTanh", "Hardtanh": "hardTanh",
                      "LeakyHardtanh": "leakyHardTanh", "LeakyHardTanh": "leakyHardTanh", "ReLU": "relu",
                      "LeakyReLU": "leakyRelu", "PReLU": "prelu", "Sigmoid": "sigmoid", "SiLU": "silu",
                      "Hardswish": "hardSwish", "Softsign": "softsign" }

        if name not in functions:
            raise ValueError (f"Unsupported activation: {name}")

        fn = functions[name]

        # NAM's enable_fast_tanh() swaps every Tanh activation for Fasttanh
        if fn == "tanh" and self.options.fastTanh:
            fn = "fastTanh"

        params = [0.01, -1.0, 1.0, 0.01, 0.01]
        slopes = None

        if isinstance (json, dict):
            if fn == "leakyRelu":
                params[0] = json.get ("negative_slope", 0.01)
            elif fn == "leakyHardTanh":
                params[1:] = [json.get ("min_val", -1.0), json.get ("max_val", 1.0), json.get ("min_slope", 0.01), json.get ("max_slope", 0.01)]
            elif fn == "prelu":
                if "negative_slopes" in json:
                    slopes = json["negative_slopes"]
                elif "negative_slope" in json:
                    slopes = [json["negative_slope"]] * numChannels

        if fn == "prelu":
            slopes = slopes or [0.01] * numChannels

            if len (slopes) != numChannels:
                raise ValueError (f"PReLU has {len (slopes)} slopes for {numChannels} channels")

        return { "function": fn, "params": params, "slopes": slopes }

    def activationConfig (self, activation):
        return f"n::ActivationConfig (n::ActivationFunction::{activation['function']}, {', '.join (self.number (p) for p in activation['params'])})"

    def slopesArgument (self, name, activation, size):
        if activation["slopes"] is None:
            return self.number (0)

        return self.addInitialiser (name, activation["slopes"])

    def valueArgument (self, name, value):
        """A prewarm value: all zeros is the processors' default, so is passed as a 0 scalar."""
        if value is None or all (v == 0 for v in value):
            return self.number (0)

        return self.addInitialiser (name, value)


#==============================================================================
def getSampleRate (model):
    # Matches nam::get_sample_rate_from_nam_file(): -1 means unknown
    return float (model.get ("sample_rate", -1.0))

def simulateLstm (layers, inputValue, frames, fast):
    """Runs an LSTM stack (a list of dicts with w, b, h, c) on a constant input for the given number of
       frames, or until it settles, updating the layers' h and c. Returns the last layer's h."""
    tanh = fastTanh if fast else math.tanh
    gate = (lambda v: 0.5 * (fastTanh (v * 0.5) + 1.0)) if fast else sigmoid

    for _ in range (frames):
        x = inputValue
        change = 0.0

        for layer in layers:
            hidden = len (layer["h"])
            xh = list (x) + layer["h"]
            ifgo = [sum (w * v for w, v in zip (row, xh)) + b for row, b in zip (layer["w"], layer["b"])]
            c = [gate (ifgo[hidden + i]) * layer["c"][i] + gate (ifgo[i]) * tanh (ifgo[2 * hidden + i]) for i in range (hidden)]
            h = [gate (ifgo[3 * hidden + i]) * tanh (c[i]) for i in range (hidden)]
            change = max ([change] + [abs (a - b) for a, b in zip (h + c, layer["h"] + layer["c"])])
            layer["h"], layer["c"] = h, c
            x = h

        if change < 1e-12:
            break

    return layers[-1]["h"]

def addLstm (gen, model, source, inputValue, prefix):
    """nam::lstm::LSTM - a stack of LSTM cells followed by a linear head.

       NAM prewarms it by running half a second of constant input through it. The first cell
       does that itself in init(), which is exact; the deeper cells get the state that this
       script settles them into, which only differs from NAM's by rounding."""
    config = model["config"]
    weights = Weights (model["weights"])
    numLayers   = config["num_layers"]
    inputSize   = config["input_size"]
    hiddenSize  = config["hidden_size"]
    inChannels  = config.get ("in_channels", 1)
    outChannels = config.get ("out_channels", 1)

    if inChannels != inputSize:
        raise ValueError ("LSTM models with in_channels != input_size aren't supported")

    if numLayers == 0:
        raise ValueError ("LSTM models with no layers aren't supported")

    fast = gen.options.fastTanh
    gateActivation = "n::ActivationFunction::" + ("fastSigmoid" if fast else "sigmoid")
    cellActivation = "n::ActivationFunction::" + ("fastTanh" if fast else "tanh")

    layers = []

    for layer in range (numLayers):
        layerInputSize = inputSize if layer == 0 else hiddenSize
        layers.append ({ "inputSize": layerInputSize,
                         "w": weights.takeMatrix (4 * hiddenSize, layerInputSize + hiddenSize),
                         "b": weights.take (4 * hiddenSize),
                         "h": weights.take (hiddenSize),
                         "c": weights.take (hiddenSize) })

    headW = weights.takeMatrix (outChannels, hiddenSize)
    headB = weights.take (outChannels)
    weights.checkAllUsed()

    # Matches the "half a second" rule of nam::lstm::LSTM::GetPrewarmSamples()
    prewarmFrames = max (int (0.5 * getSampleRate (model)), 1) if gen.options.prewarm else 0
    initialStates = [(list (l["h"]), list (l["c"])) for l in layers]
    hidden = simulateLstm (layers, inputValue, prewarmFrames, fast) if prewarmFrames > 0 else layers[-1]["h"]

    for i, layer in enumerate (layers):
        name = gen.newName (f"{prefix}lstm{i + 1}")
        first = (i == 0)
        h, c = initialStates[i] if first else (layer["h"], layer["c"])

        w  = gen.addInitialiser (f"{name}W",  layer["w"])
        b  = gen.addInitialiser (f"{name}B",  layer["b"])
        h0 = gen.addInitialiser (f"{name}H0", h)
        c0 = gen.addInitialiser (f"{name}C0", c)

        args = [layer["inputSize"], hiddenSize, w, b, h0, c0, gateActivation, cellActivation]

        if first and prewarmFrames > 0:
            args.append (prewarmFrames)
            prewarmInput = gen.valueArgument (f"{name}PrewarmInput", inputValue)

            if prewarmInput != gen.number (0):
                args.append (prewarmInput)

        gen.addNode (name, "Lstm", args)
        gen.connect (source, name)
        source = name

    name = gen.newName (f"{prefix}head")
    gen.addNode (name, "Dense", [hiddenSize, outChannels, gen.addInitialiser (f"{name}W", headW), gen.addInitialiser (f"{name}B", headB)])
    gen.connect (source, name)

    return name, outChannels, [sum (w * v for w, v in zip (row, hidden)) + b for row, b in zip (headW, headB)]


#==============================================================================
def filmConfig (layerConfig, key):
    """Matches parse_film_params() in NAM's wavenet/model.cpp"""
    film = layerConfig.get (key, False)

    if film is False or film is None:
        return { "active": False, "shift": False, "groups": 1 }

    return { "active": film.get ("active", True), "shift": film.get ("shift", True), "groups": film.get ("groups", 1) }

filmKeys = [("conv_pre_film", "convPreFiLM"), ("conv_post_film", "convPostFiLM"),
            ("input_mixin_pre_film", "inputMixinPreFiLM"), ("input_mixin_post_film", "inputMixinPostFiLM"),
            ("activation_pre_film", "activationPreFiLM"), ("activation_post_film", "activationPostFiLM"),
            ("layer1x1_post_film", "layer1x1PostFiLM"), ("head1x1_post_film", "head1x1PostFiLM")]

def perLayer (value, numLayers, what):
    if isinstance (value, list):
        if len (value) != numLayers:
            raise ValueError (f"{what} has {len (value)} entries for {numLayers} layers")
        return value

    return [value] * numLayers

class WaveNetLayer:
    """One nam::wavenet::detail::Layer: reads its weights, writes its node, and evaluates it for a constant input."""

    def __init__ (self, gen, arrayConfig, index, weights):
        c = arrayConfig
        numLayers = len (c["dilations"])

        self.channels       = c["channels"]
        self.bottleneck     = c.get ("bottleneck", self.channels)
        self.conditionSize  = c["condition_size"]
        self.kernelSize     = perLayer (c["kernel_sizes"] if "kernel_sizes" in c else c["kernel_size"], numLayers, "kernel_sizes")[index]
        self.dilation       = c["dilations"][index]
        self.groupsInput    = c.get ("groups_input", 1)
        self.groupsMixin    = c.get ("groups_input_mixin", 1)

        layer1x1 = c.get ("layer1x1", { "active": True, "groups": 1 })
        self.layer1x1, self.layer1x1Groups = layer1x1["active"], layer1x1["groups"]

        head1x1 = c.get ("head1x1", { "active": False, "out_channels": self.channels, "groups": 1 })
        self.head1x1, self.head1x1OutChannels, self.head1x1Groups = head1x1["active"], head1x1["out_channels"], head1x1["groups"]

        # Gating: either the new "gating_mode" (string or per-layer list), or the old "gated" bool
        if "gating_mode" in c:
            self.gatingMode = perLayer (c["gating_mode"], numLayers, "gating_mode")[index]
        else:
            self.gatingMode = "gated" if c.get ("gated", False) else "none"

        if self.gatingMode not in ("none", "gated", "blended"):
            raise ValueError (f"Unknown gating mode {self.gatingMode}")

        self.activation = gen.parseActivation (perLayer (c["activation"], numLayers, "activation")[index], self.bottleneck)

        secondary = ""

        if self.gatingMode != "none":
            secondary = perLayer (c.get ("secondary_activation", "Sigmoid"), numLayers, "secondary_activation")[index]

        self.secondaryActivation = gen.parseActivation (secondary, self.bottleneck)
        self.films = { name: filmConfig (c, key) for key, name in filmKeys }

        if not self.layer1x1 and self.bottleneck != self.channels:
            raise ValueError ("A layer without a layer1x1 must have bottleneck == channels")

        # Read the weights in the order of Layer::set_weights_()
        self.zChannels = self.bottleneck * (1 if self.gatingMode == "none" else 2)
        self.headChannels = self.head1x1OutChannels if self.head1x1 else self.bottleneck
        start = weights.pos

        def readConv (inChannels, outChannels, kernelSize, groups, hasBias):
            return unpackConv (weights.take (convNumWeights (inChannels, outChannels, kernelSize, groups, hasBias)),
                               inChannels, outChannels, kernelSize, groups, hasBias)

        self.conv = readConv (self.channels, self.zChannels, self.kernelSize, self.groupsInput, True)
        self.inputMixin = readConv (self.conditionSize, self.zChannels, 1, self.groupsMixin, False)
        self.layer1x1Conv = readConv (self.bottleneck, self.channels, 1, self.layer1x1Groups, True) if self.layer1x1 else None
        self.head1x1Conv = readConv (self.bottleneck, self.head1x1OutChannels, 1, self.head1x1Groups, True) if self.head1x1 else None

        filmSizes = { "convPreFiLM": self.channels, "convPostFiLM": self.zChannels,
                      "inputMixinPreFiLM": self.conditionSize, "inputMixinPostFiLM": self.zChannels,
                      "activationPreFiLM": self.zChannels, "activationPostFiLM": self.bottleneck,
                      "layer1x1PostFiLM": self.channels, "head1x1PostFiLM": self.head1x1OutChannels }

        self.filmConvs = {}

        for key, name in filmKeys:
            film = self.films[name]

            if name == "layer1x1PostFiLM" and not self.layer1x1: film["active"] = False
            if name == "head1x1PostFiLM" and not self.head1x1: film["active"] = False

            if film["active"]:
                size = filmSizes[name] * (2 if film["shift"] else 1)
                self.filmConvs[name] = readConv (self.conditionSize, size, 1, film["groups"], True)

        self.weights = weights.values[start : weights.pos]

    def film (self, name, x, condition):
        if name not in self.filmConvs:
            return x

        return applyFiLM (self.filmConvs[name], x, condition, self.films[name]["shift"])

    def evaluate (self, x, condition):
        """Returns (residual output, head output) for a constant input, following Layer::Process()"""
        convOut = self.film ("convPostFiLM", applyConv (self.conv, self.film ("convPreFiLM", x, condition)), condition)
        mixinOut = self.film ("inputMixinPostFiLM", applyConv (self.inputMixin, self.film ("inputMixinPreFiLM", condition, condition)), condition)
        z = self.film ("activationPreFiLM", [a + b for a, b in zip (convOut, mixinOut)], condition)

        b = self.bottleneck

        if self.gatingMode == "none":
            a = applyActivation (self.activation, z)
        else:
            top = z[:b]
            gate = applyActivation (self.secondaryActivation, z[b:])
            activated = applyActivation (self.activation, top)

            if self.gatingMode == "gated":
                a = [p * g for p, g in zip (activated, gate)]
            else:
                a = [g * p + (1.0 - g) * t for p, g, t in zip (activated, gate, top)]

        a = self.film ("activationPostFiLM", a, condition)

        if self.layer1x1:
            residual = self.film ("layer1x1PostFiLM", applyConv (self.layer1x1Conv, a), condition)
            out = [v + r for v, r in zip (x, residual)]
        else:
            out = list (x)

        head = self.film ("head1x1PostFiLM", applyConv (self.head1x1Conv, a), condition) if self.head1x1 else a
        return out, head

    def addNode (self, gen, name, prewarmInput, prewarmCondition):
        def film (f):
            return f"n::FiLMConfig ({gen.boolean (f['active'])}, {gen.boolean (f['shift'])}, {f['groups']})"

        config = (f"n::WaveNetLayerConfig (n::GatingMode::{self.gatingMode}, "
                  + f"{gen.activationConfig (self.activation)}, {gen.activationConfig (self.secondaryActivation)}, "
                  + f"{gen.boolean (self.layer1x1)}, {gen.boolean (self.head1x1)}, "
                  + ", ".join (film (self.films[n]) for _, n in filmKeys) + ")")

        args = [self.conditionSize, self.channels, self.bottleneck, self.kernelSize, self.dilation,
                self.groupsInput, self.groupsMixin, self.layer1x1Groups, self.head1x1OutChannels, self.head1x1Groups,
                config, len (self.weights), gen.addInitialiser (f"{name}Weights", self.weights)]

        optionalArgs = [gen.slopesArgument (f"{name}Slopes", self.activation, self.bottleneck),
                        gen.slopesArgument (f"{name}SecondarySlopes", self.secondaryActivation, self.bottleneck),
                        gen.valueArgument (f"{name}PrewarmConvInput", self.film ("convPreFiLM", prewarmInput, prewarmCondition) if prewarmInput is not None else None)]

        # Trailing defaults can be left out
        while optionalArgs and optionalArgs[-1] == gen.number (0):
            optionalArgs.pop()

        gen.addNode (name, "WaveNetLayer", args + optionalArgs)


def addConv1d (gen, name, weights, inChannels, outChannels, kernelSize, dilation, groups, hasBias, prewarmInput):
    w = weights.take (convNumWeights (inChannels, outChannels, kernelSize, groups, hasBias))
    args = [inChannels, outChannels, kernelSize, dilation, groups, gen.boolean (hasBias), len (w), gen.addInitialiser (f"{name}Weights", w)]
    prewarm = gen.valueArgument (f"{name}PrewarmInput", prewarmInput)

    if prewarm != gen.number (0):
        args.append (prewarm)

    gen.addNode (name, "Conv1d", args)
    return unpackConv (w, inChannels, outChannels, kernelSize, groups, hasBias)

def addConv1x1 (gen, name, weights, inChannels, outChannels, groups, hasBias):
    w = weights.take (convNumWeights (inChannels, outChannels, 1, groups, hasBias))
    gen.addNode (name, "Conv1x1", [inChannels, outChannels, groups, gen.boolean (hasBias), len (w), gen.addInitialiser (f"{name}Weights", w)])
    return unpackConv (w, inChannels, outChannels, 1, groups, hasBias)

def addWaveNet (gen, model, source, inputValue, prefix):
    """nam::wavenet::WaveNet: layer arrays of WaveNetLayers, an optional post-stack head, and the head scale."""
    config = model["config"]
    weights = Weights (model["weights"])

    # A slimmable WaveNet (nam::slimmable_wavenet) is a plain WaveNet at full size
    for layerArray in config["layers"]:
        if layerArray.get ("slimmable") and gen.options.slimmableSize < 1.0:
            raise ValueError ("Slimmable WaveNets can only be converted at full size so far")

    inChannels = config.get ("in_channels", 1)

    # The condition is the input, or the output of a nested condition DSP model
    condition, conditionValue = source, inputValue

    if config.get ("condition_dsp"):
        condition, _, conditionValue = addModel (gen, config["condition_dsp"], source, inputValue, prefix + "cond_")

    layerSource, layerValue = source, inputValue
    headSource, headValue = None, None

    for a, arrayConfig in enumerate (config["layers"]):
        arrayPrefix = f"{prefix}a{a + 1}"

        if arrayConfig["condition_size"] != len (conditionValue):
            raise ValueError (f"Layer array {a} has condition_size {arrayConfig['condition_size']}, but the condition has {len (conditionValue)} channels")

        # Rechannel: a 1x1 from the array's input to its channels
        rechannel = gen.newName (f"{arrayPrefix}rechannel")
        rechannelConv = addConv1x1 (gen, rechannel, weights, arrayConfig["input_size"], arrayConfig["channels"], 1, False)
        gen.connect (layerSource, rechannel)
        layerSource, layerValue = rechannel, applyConv (rechannelConv, layerValue)

        # The layers, whose head outputs are summed by connecting them all to the head rechannel
        headRechannel = gen.newName (f"{arrayPrefix}head")
        headSum = list (headValue) if headValue is not None else None

        for l in range (len (arrayConfig["dilations"])):
            layer = WaveNetLayer (gen, arrayConfig, l, weights)
            name = gen.newName (f"{arrayPrefix}l{l + 1}")
            layer.addNode (gen, name, layerValue if gen.options.prewarm else None, conditionValue if gen.options.prewarm else None)

            gen.connect (layerSource, f"{name}.in")
            gen.connect (condition, f"{name}.condition")
            gen.connect (f"{name}.head", headRechannel)

            layerValue, head = layer.evaluate (layerValue, conditionValue)
            layerSource = f"{name}.out"
            headSum = head if headSum is None else [s + h for s, h in zip (headSum, head)]

        if headSource is not None:
            gen.connect (headSource, headRechannel)

        # Head rechannel: a "head" object, or the legacy head_size + head_bias
        head = arrayConfig.get ("head")

        if head:
            headSize, headKernelSize, headBias, headDilation = head["out_channels"], head["kernel_size"], head["bias"], head.get ("head_dilation", 1)
        else:
            headSize, headKernelSize, headBias, headDilation = arrayConfig["head_size"], 1, arrayConfig["head_bias"], 1

        headConv = addConv1d (gen, headRechannel, weights, len (headSum), headSize, headKernelSize, headDilation, 1, headBias,
                              headSum if gen.options.prewarm else None)
        headSource, headValue = headRechannel, applyConv (headConv, headSum)

    # Post-stack head: for each kernel, an activation then a convolution
    postHead = config.get ("head")
    postHeadLayers = []

    if postHead:
        cin = headValue and len (headValue)

        for i, kernelSize in enumerate (postHead["kernel_sizes"]):
            cout = postHead["out_channels"] if i == len (postHead["kernel_sizes"]) - 1 else postHead["channels"]
            w = weights.take (convNumWeights (cin, cout, kernelSize, 1, True))
            postHeadLayers.append ((cin, cout, kernelSize, w))
            cin = cout

    headScale = weights.take (1)[0]
    weights.checkAllUsed()

    if config.get ("head_scale") is not None and abs (config["head_scale"] - headScale) > 1e-6 * abs (headScale):
        print (f"Note: the weights' head scale ({headScale}) differs from the config's ({config['head_scale']}); using the weights' value as NAM does", file = sys.stderr)

    scale = gen.newName (f"{prefix}headScale")
    gen.addNode (scale, "Scale", [len (headValue), gen.number (headScale)])
    gen.connect (headSource, scale)
    source, value = scale, [v * headScale for v in headValue]

    for i, (cin, cout, kernelSize, w) in enumerate (postHeadLayers):
        activation = gen.parseActivation (postHead["activation"], cin)
        actName = gen.newName (f"{prefix}postHeadActivation{i + 1}")
        args = [cin, gen.activationConfig (activation)]

        if activation["slopes"] is not None:
            args.append (gen.slopesArgument (f"{actName}Slopes", activation, cin))

        gen.addNode (actName, "Activation", args)
        gen.connect (source, actName)
        value = applyActivation (activation, value)

        convName = gen.newName (f"{prefix}postHeadConv{i + 1}")
        conv = addConv1d (gen, convName, Weights (w), cin, cout, kernelSize, 1, 1, True, value if gen.options.prewarm else None)
        gen.connect (actName, convName)
        source, value = convName, applyConv (conv, value)

    return source, len (value), value


def addLinear (gen, model, source, inputValue, prefix):
    """nam::Linear - an impulse response."""
    config = model["config"]
    inChannels, outChannels = config.get ("in_channels", 1), config.get ("out_channels", 1)
    receptiveField, hasBias = config["receptive_field"], config["bias"]
    w = model["weights"]

    # NAM's "implementation" setting only chooses how NAM convolves, so it's ignored here
    name = gen.newName (f"{prefix}linear")
    args = [inChannels, outChannels, receptiveField, gen.boolean (hasBias), len (w), gen.addInitialiser (f"{name}Weights", w)]
    prewarm = gen.valueArgument (f"{name}PrewarmInput", inputValue if gen.options.prewarm else None)

    if prewarm != gen.number (0):
        args.append (prewarm)

    gen.addNode (name, "Linear", args)
    gen.connect (source, name)

    # The constant output: the bias, plus each path's response sum times its input
    equal = inChannels == outChannels
    numKernels = 1 if equal else max (inChannels, outChannels)

    if len (w) != receptiveField * numKernels + ((1 if equal else outChannels) if hasBias else 0):
        raise ValueError ("Linear model has the wrong number of weights")

    kernelSums = [sum (w[k * receptiveField : (k + 1) * receptiveField]) for k in range (numKernels)]
    biases = w[receptiveField * numKernels:] if hasBias else [0.0] * outChannels
    value = [biases[0 if equal else o] for o in range (outChannels)]

    for path in range (max (inChannels, outChannels)):
        value[0 if outChannels == 1 else path] += kernelSums[0 if equal else path] * inputValue[0 if inChannels == 1 else path]

    return name, outChannels, value

def addConvNet (gen, model, source, inputValue, prefix):
    """nam::convnet::ConvNet - blocks of a kernel-2 dilated convolution, an optional batchnorm and
       an activation, followed by a linear head."""
    config = model["config"]
    weights = Weights (model["weights"])
    channels, batchnorm, groups = config["channels"], config["batchnorm"], config.get ("groups", 1)
    inChannels, outChannels = config.get ("in_channels", 1), config.get ("out_channels", 1)
    activation = gen.parseActivation (config["activation"], channels)
    value = inputValue

    for i, dilation in enumerate (config["dilations"]):
        conv = gen.newName (f"{prefix}conv{i + 1}")
        convWeights = addConv1d (gen, conv, weights, inChannels if i == 0 else channels, channels, 2, dilation, groups,
                                 not batchnorm, value if gen.options.prewarm else None)
        gen.connect (source, conv)
        source, value = conv, applyConv (convWeights, value)

        if batchnorm:
            bn = gen.newName (f"{prefix}batchNorm{i + 1}")
            w = weights.take (4 * channels + 1)
            gen.addNode (bn, "BatchNorm", [channels, len (w), gen.addInitialiser (f"{bn}Weights", w)])
            gen.connect (source, bn)

            mean, variance, weight, bias = (w[k * channels : (k + 1) * channels] for k in range (4))
            scale = [weight[c] / math.sqrt (w[-1] + variance[c]) for c in range (channels)]
            source, value = bn, [value[c] * scale[c] + bias[c] - scale[c] * mean[c] for c in range (channels)]

        act = gen.newName (f"{prefix}activation{i + 1}")
        args = [channels, gen.activationConfig (activation)]

        if activation["slopes"] is not None:
            args.append (gen.slopesArgument (f"{act}Slopes", activation, channels))

        gen.addNode (act, "Activation", args)
        gen.connect (source, act)
        source, value = act, applyActivation (activation, value)

    head = gen.newName (f"{prefix}head")
    headConv = addConv1x1 (gen, head, weights, channels, outChannels, 1, True)
    gen.connect (source, head)
    weights.checkAllUsed()

    return head, outChannels, applyConv (headConv, value)

def addSequential (gen, model, source, inputValue, prefix):
    """nam::sequential::SequentialModel - complete models in series. Each is prewarmed with the
       settled output of the one before it."""
    value, channels = inputValue, len (inputValue)

    for i, child in enumerate (model["config"]["models"]):
        source, channels, value = addModel (gen, child, source, value, f"{prefix}m{i + 1}_")

    return source, channels, value

def addSlimmableContainer (gen, model, source, inputValue, prefix):
    """nam::container::ContainerModel - runs one of its submodels, chosen by the slimmable size:
       the first whose max_value is above it, or else the last. Normally only the chosen submodel
       is converted; with --switchable they all are, and the size can be changed at run time."""
    submodels = model["config"]["submodels"]

    if not submodels:
        raise ValueError ("SlimmableContainer has no submodels")

    maxValues = [s["max_value"] for s in submodels]

    if any (b <= a for a, b in zip (maxValues, maxValues[1:])) or maxValues[-1] < 1.0:
        raise ValueError ("SlimmableContainer submodels must be sorted by ascending max_value, with the last at least 1.0")

    size = gen.options.slimmableSize
    chosen = next ((i for i, m in enumerate (maxValues) if size < m), len (submodels) - 1)

    # A container nested in a switchable one's submodel keeps a fixed size
    if not gen.options.switchable or len (submodels) == 1 or gen.scope is not gen.modelScope:
        return addModel (gen, submodels[chosen]["model"], source, inputValue, prefix)

    return addSwitchableContainer (gen, submodels, chosen, source, inputValue, prefix)

def addSwitchableContainer (gen, submodels, chosen, source, inputValue, prefix):
    """Makes each submodel a graph of its own, run by a generated processor that owns them as
       nodes and advances only the one chosen by its modelSize event. Like
       ContainerModel::SetSlimmableSize(), it resets a newly chosen submodel to its prewarmed state."""
    labels = ["Lite", "Full"] if len (submodels) == 2 else [f"Size{i + 1}" for i in range (len (submodels))]
    namePrefix = gen.options.name + "".join (p.capitalize() for p in prefix.split ("_"))
    graphs, values, outChannels = [], [], None
    firstDeclaration = len (gen.declarations)

    # When the container is the whole model, the switch is the model, rather than a node in its graph
    isWholeModel = source == "in" and prefix == ""

    for submodel, label in zip (submodels, labels):
        scope = GraphScope()
        gen.scope = scope
        output, channels, value = addModel (gen, submodel["model"], "in", inputValue, "")
        gen.connect (output, "out")
        gen.scope = gen.modelScope

        if scope.hasLinear:
            raise ValueError ("Linear models can't be used in a switchable SlimmableContainer, as they can't be reset")

        if outChannels is not None and channels != outChannels:
            raise ValueError ("The submodels of a SlimmableContainer have different numbers of output channels")

        outChannels = channels
        graphName = f"{namePrefix}{label}Model"
        scope.connections += [("reset", f"{n}.reset") for n in scope.resettableNodes]

        gen.declarations.append (gen.graphSource (graphName, [f"    input stream {gen.elementType}<{len (inputValue)}> in;",
                                                              f"    output stream {gen.elementType}<{channels}> out;",
                                                              "    input event void reset;"], scope))
        graphs.append ((label.lower(), graphName))
        values.append (value)

    switchName = f"{namePrefix}Model" if isWholeModel else f"{namePrefix}Switch"
    gen.declarations.insert (firstDeclaration, gen.switchSource (switchName, graphs, [s["max_value"] for s in submodels], chosen,
                                                                 len (inputValue), outChannels))
    gen.switchLabels.append ((labels, chosen))

    if isWholeModel:
        gen.modelIsSwitch = True
        return "in", outChannels, values[chosen]

    name = gen.newName (f"{prefix}slimmable")
    gen.addNodeDeclaration (name, switchName)
    gen.connect (source, name)
    gen.connect ("modelSize", f"{name}.modelSize")
    gen.modelScope.switchNodes.append (name)

    return name, outChannels, values[chosen]


architectures = {
    "LSTM":               addLstm,
    "WaveNet":            addWaveNet,
    "Linear":             addLinear,
    "ConvNet":            addConvNet,
    "Sequential":         addSequential,
    "SlimmableContainer": addSlimmableContainer,
}

def addModel (gen, model, source, inputValue, prefix):
    """Adds the nodes for a (possibly nested) model, fed from the given source endpoint.
       Returns its output endpoint, channel count, and output value while prewarming."""
    architecture = model.get ("architecture")

    if architecture not in architectures:
        raise ValueError (f"Unsupported NAM architecture: {architecture}")

    return architectures[architecture] (gen, model, source, inputValue, prefix)


#==============================================================================
def generate (model, options):
    gen = Generator ("float64" if options.useFloat64 else "float", options)
    inChannels = model["config"].get ("in_channels", 1)

    output, outChannels, _ = addModel (gen, model, "in", [0.0] * inChannels, "")
    gen.connect (output, "out")

    gen.ioBlock.append (f"    input stream {gen.elementType}<{inChannels}> in;")
    gen.ioBlock.append (f"    output stream {gen.elementType}<{outChannels}> out;")

    if options.switchable and not gen.switchLabels:
        print ("Note: the model has no SlimmableContainer, so --switchable has no effect", file = sys.stderr)

    return gen

def getParameters (gen, options):
    """With switchable containers, the main graph has a modelSize parameter, and the model graph an input for it."""
    if not gen.switchLabels:
        return "", "", []

    initial = options.slimmableSize
    annotation = f'name: "Model Size", min: 0, max: 1, init: {initial}'

    # A two-way switch is shown as a Lite/Full choice, whose values are 0 and 1
    if all (len (labels) == 2 for labels, _ in gen.switchLabels):
        initial = gen.switchLabels[0][1]
        annotation = f'name: "Model Size", min: 0, max: 1, init: {initial}, text: "Lite|Full"'

    return (f"    input event float32 modelSize [[ {annotation} ]];\n",
            "        modelSize -> model.modelSize;\n",
            ["    input event float32 modelSize;"])

def getRateSuffix (model, options):
    """The model runs at the rate it was trained at, with its streams resampled to and from the host's rate"""
    sampleRate = getSampleRate (model)

    if not options.resample or sampleRate <= 0:
        return ""

    return f" @ {int (sampleRate)}" if sampleRate == int (sampleRate) else f" @ {sampleRate}"

def replacePlaceholders (text, gen, options, model):
    description = model.get ("metadata", {}).get ("name") or "Neural Amp Modeler model"

    parameters, parameterConnections, modelInputs = getParameters (gen, options)
    declarations = gen.declarations

    # The model graph, unless the model is a switchable container, whose switch processor is the model
    if not gen.modelIsSwitch:
        declarations = [gen.graphSource (f"{options.name}Model", gen.ioBlock + modelInputs, gen.modelScope)] + declarations

    return text.replace ("{RATE}", getRateSuffix (model, options)) \
               .replace ("{NAME}", options.name) \
               .replace ("{DESCRIPTION}", description) \
               .replace ("{SOURCE}", os.path.basename (options.model)) \
               .replace ("{IOBLOCK}", "\n".join (gen.ioBlock)) \
               .replace ("{PARAMETERS}\n", parameters) \
               .replace ("{PARAMETER_CONNECTIONS}\n", parameterConnections) \
               .replace ("{DECLARATIONS}", "".join ("\n" + d + "\n" for d in declarations))

def writePatch (gen, options, model):
    def loadTemplate (filename):
        with open (os.path.join (patchTemplateDir, filename), "r") as f:
            return replacePlaceholders (f.read(), gen, options, model)

    modelSource = loadTemplate ("model.cmajor")

    if options.outputDir is None:
        print (modelSource)
        return

    os.makedirs (options.outputDir, exist_ok = True)
    shutil.copyfile (os.path.join (patchTemplateDir, "nam.cmajor"), os.path.join (options.outputDir, "nam.cmajor"))

    with open (os.path.join (options.outputDir, "model.cmajor"), "w") as f:
        f.write (modelSource)

    with open (os.path.join (options.outputDir, "model.cmajorpatch"), "w") as f:
        f.write (loadTemplate ("model.cmajorpatch"))


def parseSlimmableSize (text):
    sizes = { "lite": 0.0, "full": 1.0 }
    return sizes[text.lower()] if text.lower() in sizes else float (text)

def main (argv):
    parser = argparse.ArgumentParser (description = "Generates a Cmajor patch from a Neural Amp Modeler (.nam) model. "
                                                    "If no output folder is given, the model's Cmajor graph is printed.")
    parser.add_argument ("model", help = "the .nam file to convert")
    parser.add_argument ("--outputDir", help = "a folder into which the generated patch will be written")
    parser.add_argument ("--name", default = "Model", help = "the name of the generated graph and patch")
    parser.add_argument ("--exactTanh", dest = "fastTanh", action = "store_false",
                         help = "use exact tanh (and sigmoid in LSTMs), as NAM does without enable_fast_tanh(). By default, "
                                "NAM's fast approximations are used, like the NAM plugin, and they're much faster in Cmajor")
    parser.add_argument ("--noPrewarm", dest = "prewarm", action = "store_false", help = "don't prewarm the model's state, as NAM does in Reset()")
    parser.add_argument ("--slimmableSize", type = parseSlimmableSize, default = 1.0,
                         help = "for slimmable models, the size to convert: 0 to 1 as NAM's SetSlimmableSize(), or 'lite' (0) or 'full' (1, the default). "
                                "With --switchable, the initial size")
    parser.add_argument ("--switchable", action = "store_true",
                         help = "convert every submodel of a SlimmableContainer (e.g. A2's Lite and Full), and add a modelSize "
                                "parameter that chooses which one runs, at run time")
    parser.add_argument ("--useFloat64", action = "store_true", help = "generate a float64 model instead of float32")
    parser.add_argument ("--noResampling", dest = "resample", action = "store_false",
                         help = "run the model at the host's rate, rather than resampling to the rate it was trained at")
    options = parser.parse_args (argv)

    with open (options.model, "r") as f:
        model = json.load (f)

    try:
        writePatch (generate (model, options), options, model)
    except ValueError as e:
        print (f"Error: {e}", file = sys.stderr)
        sys.exit (1)

if __name__ == "__main__":
    main (sys.argv[1:])
