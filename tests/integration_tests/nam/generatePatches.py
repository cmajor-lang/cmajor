#!/usr/bin/env python3

# Regenerates the Cmajor patches used by testLayers.cmajtest from the NAM example
# models, using tools/nam/namToCmajor.py, and rewrites testLayers.cmajtest itself.
# Run it after changing the layer library (tools/nam/patchTemplate/nam.cmajor), the
# converter, or the list of cases below.
#
# Each case gets a folder tests/<case> holding the input (a copy of input.wav), the
# generated patch, and expectedOutput-out.wav, which is written by NAM's C++ the first
# time the test runs (use --singleThread for that, or the Cmajor patch may get there first).

import json, os, shutil, subprocess, sys

testDir = os.path.dirname (os.path.abspath (__file__))
converter = os.path.join (testDir, "../../../tools/nam/namToCmajor.py")

# (case name, model file relative to this folder, prewarm, fast tanh, float64, and optionally a dict
# of extras). The NAM examples come from NeuralAmpModelerCore; test_models holds synthetic ones made
# by makeTestModels.py. The extras are "args", more namToCmajor.py arguments, and "slimmableSizes",
# a list of (frame, size) changes for SetSlimmableSize(), which are written to modelSize.json for
# both NAM and the patch's modelSize input. Their frames must be multiples of the block size.
examples = "NeuralAmpModelerCore/example_models/"

def switches (*sizes):
    return { "args": ["--switchable"], "slimmableSizes": list (sizes) }

cases = [
    ("lstm/noPrewarm",                    examples + "lstm.nam",                     False, False, False),
    ("lstm/prewarm",                      examples + "lstm.nam",                     True,  False, False),
    ("lstm/fastTanh",                     examples + "lstm.nam",                     True,  True,  False),
    ("lstm_2layer",                       "test_models/lstm_2layer.nam",             True,  False, False),
    ("wavenet/noPrewarm",                 examples + "wavenet.nam",                  False, False, False),
    ("wavenet/prewarm",                   examples + "wavenet.nam",                  True,  False, False),
    ("wavenet/fastTanh",                  examples + "wavenet.nam",                  True,  True,  False),
    ("wavenet_a1_standard",               examples + "wavenet_a1_standard.nam",      True,  False, False),
    ("wavenet_condition_dsp",             examples + "wavenet_condition_dsp.nam",    True,  False, False),
    ("wavenet_a2_feature_test/prewarm",   examples + "wavenet_a2_feature_test.nam",  True,  False, False),
    ("wavenet_a2_feature_test/noPrewarm", examples + "wavenet_a2_feature_test.nam",  False, False, False),
    ("slimmable_wavenet",                 examples + "slimmable_wavenet.nam",        True,  False, False),
    ("slimmable_container",               examples + "slimmable_container.nam",      True,  False, False),
    ("a2",                                examples + "A2.nam",                       True,  False, False),
    ("a2_lite",                           examples + "A2.nam",                       True,  False, False,
         { "args": ["--slimmableSize", "lite"], "slimmableSizes": [(0, 0.0)] }),
    ("a2_switchable",                     examples + "A2.nam",                       True,  False, False,
         switches ((3200, 0.0), (6400, 1.0), (9600, 0.25))),
    ("slimmable_container_switchable",    examples + "slimmable_container.nam",      True,  False, False,
         switches ((2400, 0.0), (4800, 0.5), (7200, 1.0), (9600, 0.4))),
    ("convnet",                           "test_models/convnet.nam",                 True,  False, False),
    ("convnet_batchnorm",                 "test_models/convnet_batchnorm.nam",       True,  False, False),
    ("linear",                            "test_models/linear.nam",                  True,  False, False),
    ("sequential",                        "test_models/sequential.nam",              True,  False, False),
    ("linear_long",                       "test_models/linear_long.nam",             True,  False, False),
    ("linear_channels",                   "test_models/linear_channels.nam",         True,  False, False),
    ("linear_float64",                    "test_models/linear.nam",                  True,  False, True),
    ("linear_long_float64",               "test_models/linear_long.nam",             True,  False, True),
    ("linear_channels_float64",           "test_models/linear_channels.nam",         True,  False, True),
    ("lstm_float64",                      examples + "lstm.nam",                     True,  False, True),
    ("wavenet_float64",                   examples + "wavenet.nam",                  True,  False, True),
    ("wavenet_a2_feature_test_float64",   examples + "wavenet_a2_feature_test.nam",  True,  False, True),
    ("convnet_batchnorm_float64",         "test_models/convnet_batchnorm.nam",       True,  False, True),
]

samplesToRender = 12000

header = """//  //
//  //     ,ad888ba,                                88
//  //    d8"'    "8b
//  //   d8            88,dPba,,adPba,   ,adPPYba,  88      The Cmajor Language
//  //   88            88P'  "88"   "8a        '88  88
//  //   Y8,           88     88     88  ,adPPPP88  88      (c)2026 Cmajor Software Ltd
//  //    Y8a.   .a8P  88     88     88  88,   ,88  88      https://cmajor.dev
//  //     '"Y888Y"'   88     88     88  '"8bbP"Y8  88
//  //                                             ,88
//  //

// Compares the Cmajor NAM layers (tools/nam/patchTemplate/nam.cmajor) with NeuralAmpModelerCore.
// GENERATED by generatePatches.py - edit the cases there.
//
// Each case runs twice over the same subDir: first namTest.cpp, which loads the .nam model with
// NAM's own C++ code, and then the Cmajor patch that namToCmajor.py generated from the same model.
// Both must match expectedOutput-out.wav, which the NAM run writes if it's missing, so delete it
// and run with --singleThread to regenerate the reference after updating NeuralAmpModelerCore.
//
// The reference is built with -ffp-contract=off, since whether the compiler fuses multiply-adds
// differs between platforms, which would make the reference output platform-specific.
// It's built with optimisationLevel 1 (-O1), whatever -O level the test run uses: optimisation
// doesn't change the output (it's bit-identical), and -O1 compiles much faster than -O3 while
// running much faster than -O0, which keeps these tests quick on low-powered Linux hosts.
// Fixing the level also gives every run the same compiler command line, so ccache can reuse
// one build across runs at different -O levels; an --O0 run would also add -g, which makes the
// build much slower and stops ccache reusing it, because each build runs in a new temporary folder.
// It's also built with hidden visibility: otherwise g++ on Linux makes NAM's registry singleton
// a GNU_UNIQUE symbol, shared by every reference library loaded into the process, and the
// second one to load aborts with "Config parser already registered".
// On Linux it links -lstdc++fs, since older libstdc++s (e.g. on the Jetson) keep NAM's filesystem
// code in that separate static library, and without it the reference fails to load.
// The reference isn't run on Windows.

function runScriptExcludingWindows (options)
{
    if (getOperatingSystemName() == "Windows")
    {
        const testSection = getCurrentTestSection();

        testSection.reportUnsupported ("Test is unsupported on " + getOperatingSystemName());
        return;
    }

    runScript (options);
}

## global

graph Mono [[ main ]]
{
    input stream float<1> in;
    output stream float<1> out;
}
"""

def namReference (model, prewarm, fastTanh, slimmableSizesFile):
    path = 'getCurrentTestSection().getAbsolutePath()'
    nam = path + ' + "NeuralAmpModelerCore'
    sizes = f' -DSLIMMABLE_SIZES=" + {path} + "{slimmableSizesFile}' if slimmableSizesFile else ""
    args = (f'"-w -ffp-contract=off -fvisibility=hidden -fvisibility-inlines-hidden -DINPUTS=1 -DOUTPUTS=1 -DBLOCK_SIZE=32 -DPREWARM={int (prewarm)} -DFAST_TANH={int (fastTanh)}'
            f' -DMODEL=" + {path} + "{model}{sizes}'
            f' -I" + {path} + " -I" + {nam} -I" + {nam}/NAM -I" + {nam}/Dependencies/eigen -I" + {nam}/Dependencies/nlohmann"')
    return f'{{ type: "cpp", overrideSource: {path} + "namTest.cpp", extraCompileArgs: {args}, linux: {{ extraLinkerArgs: "-lstdc++fs" }} }}'

def generate():
    test = header

    for name, model, prewarm, fastTanh, useFloat64, *extras in cases:
        extras = extras[0] if extras else {}
        caseDir = os.path.join (testDir, "tests", name)
        os.makedirs (caseDir, exist_ok = True)
        shutil.copyfile (os.path.join (testDir, "input.wav"), os.path.join (caseDir, "in.wav"))

        args = [sys.executable, converter, os.path.join (testDir, model), "--outputDir", os.path.join (caseDir, "patch")]

        if not prewarm:  args.append ("--noPrewarm")
        if not fastTanh: args.append ("--exactTanh")
        if useFloat64:   args.append ("--useFloat64")

        subprocess.run (args + extras.get ("args", []), check = True)

        slimmableSizesFile = None

        if "slimmableSizes" in extras:
            slimmableSizesFile = f"tests/{name}/modelSize.json"

            with open (os.path.join (testDir, slimmableSizesFile), "w") as f:
                json.dump ([{ "frameOffset": frame, "event": size } for frame, size in extras["slimmableSizes"]], f, indent = 4)
                f.write ("\n")

        options = f'frequency:48000, blockSize:32, samplesToRender:{samplesToRender}, subDir:"tests/{name}"'
        test += f"\n## runScriptExcludingWindows ({{ {options}, optimisationLevel: 1, engine: {namReference (model, prewarm, fastTanh, slimmableSizesFile)} }})\n"
        test += f'\n## runScript ({{ {options}, patch: "tests/{name}/patch/model.cmajorpatch", maxDiffDb: -90 }})\n'

    with open (os.path.join (testDir, "testLayers.cmajtest"), "w") as f:
        f.write (test)

generate()
