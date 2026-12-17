#!/usr/bin/env python3

# Writes synthetic .nam models, with random (but deterministic) weights, for the NAM
# architectures that NeuralAmpModelerCore's example_models don't cover. They're written
# to test_models/, and only need regenerating if this script changes.

import json, math, os, random

testDir = os.path.dirname (os.path.abspath (__file__))
outputDir = os.path.join (testDir, "test_models")

def randomWeights (rng, count, scale):
    return [round (rng.uniform (-scale, scale), 7) for _ in range (count)]

def model (architecture, config, weights, sampleRate = 48000):
    return { "version": "0.7.0", "architecture": architecture, "config": config, "weights": weights,
             "sample_rate": sampleRate, "metadata": { "name": f"Synthetic {architecture} test model" } }

def convNet (rng, channels, dilations, batchnorm, activation):
    weights = []
    inChannels = 1

    for _ in dilations:
        weights += randomWeights (rng, channels * inChannels * 2, 1.0 / math.sqrt (2 * inChannels))

        if batchnorm:
            weights += randomWeights (rng, channels, 0.1)                                  # running mean
            weights += [round (rng.uniform (0.5, 2.0), 7) for _ in range (channels)]       # running variance
            weights += [round (rng.uniform (0.5, 1.5), 7) for _ in range (channels)]       # weight
            weights += randomWeights (rng, channels, 0.1)                                  # bias
            weights += [1e-5]                                                              # epsilon
        else:
            weights += randomWeights (rng, channels, 0.1)                                  # conv bias

        inChannels = channels

    weights += randomWeights (rng, channels, 1.0 / math.sqrt (channels)) + randomWeights (rng, 1, 0.05)   # head

    return model ("ConvNet", { "channels": channels, "dilations": dilations, "batchnorm": batchnorm, "activation": activation }, weights)

def linear (rng, receptiveField, bias, inChannels = 1, outChannels = 1):
    numKernels = 1 if inChannels == outChannels else max (inChannels, outChannels)
    numBiases = 1 if inChannels == outChannels else outChannels
    weights = []

    for _ in range (numKernels):
        weights += [round (rng.gauss (0, 1) * math.exp (-6.0 * t / receptiveField) / math.sqrt (receptiveField), 7) for t in range (receptiveField)]

    if bias:
        weights += randomWeights (rng, numBiases, 0.05)

    config = { "receptive_field": receptiveField, "bias": bias }

    if inChannels != 1 or outChannels != 1:
        config.update ({ "in_channels": inChannels, "out_channels": outChannels })

    return model ("Linear", config, weights)

def lstm (rng, numLayers, hiddenSize):
    weights = []

    for layer in range (numLayers):
        inputSize = 1 if layer == 0 else hiddenSize
        weights += randomWeights (rng, 4 * hiddenSize * (inputSize + hiddenSize), 1.0 / math.sqrt (hiddenSize))
        weights += randomWeights (rng, 4 * hiddenSize, 0.5)
        weights += randomWeights (rng, 2 * hiddenSize, 0.1)        # initial hidden and cell states

    weights += randomWeights (rng, hiddenSize, 1.0 / math.sqrt (hiddenSize)) + randomWeights (rng, 1, 0.05)

    return model ("LSTM", { "num_layers": numLayers, "input_size": 1, "hidden_size": hiddenSize }, weights)

def main():
    rng = random.Random (1234)
    os.makedirs (outputDir, exist_ok = True)

    models = {
        "convnet.nam":           convNet (rng, 4, [1, 2, 4, 8, 16], False, "Tanh"),
        "convnet_batchnorm.nam": convNet (rng, 3, [1, 2, 4, 8], True, { "type": "LeakyReLU", "negative_slope": 0.05 }),
        "linear.nam":            linear (rng, 200, True),
        "lstm_2layer.nam":       lstm (rng, 2, 5),
    }

    # A Linear with a bias feeding a 2-layer LSTM, so that the LSTM is prewarmed with a non-zero input
    models["sequential.nam"] = model ("Sequential", { "models": [linear (rng, 32, True), lstm (rng, 2, 4)] }, [])

    # Long enough for NAM to use its FFT convolution
    models["linear_long.nam"] = linear (rng, 4096, True)

    # Linears with each channel layout, the later ones prewarmed with the biases of those before
    models["linear_channels.nam"] = model ("Sequential", { "models": [linear (rng, 300, True, 1, 2),
                                                                      linear (rng, 4096, True, 2, 2),
                                                                      linear (rng, 700, True, 2, 1)] }, [])

    for name, m in models.items():
        with open (os.path.join (outputDir, name), "w") as f:
            json.dump (m, f)

main()
