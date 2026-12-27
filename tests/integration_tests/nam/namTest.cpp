// Reference engine for the NAM layer tests.
//
// This file replaces the generated C++ for a cpp-engine test (via the engine's
// overrideSource option), so that the output of the real NeuralAmpModelerCore
// implementation can be compared against the Cmajor layers. The model is loaded
// with NAM's own get_dsp(), so it goes through exactly the same parsing and
// weight-loading path as the NAM plugin.
//
// Compile-time options (pass with -D in extraCompileArgs):
//   MODEL=<path>     the .nam file to load
//   INPUTS/OUTPUTS   the channel counts of the test graph
//   PREWARM=0|1      whether Reset() should prewarm the model (NAM's default is 1)
//   BLOCK_SIZE=n     the maximum block size passed to Reset(). NAM's prewarm runs
//                    whole blocks, so it rounds its prewarm length up to a multiple
//                    of this, which the test's block size must not exceed
//   FAST_TANH=0|1    whether to enable NAM's fast tanh/sigmoid approximations
//   SLIMMABLE_SIZES=<path>  a JSON file of { frameOffset, event } items, as the Cmajor patch's
//                    modelSize input gets, each passed to SetSlimmableSize() at its frame,
//                    which must be at the start of a block
//   NAM_ENABLE_A2_FAST   enables NAM's specialised implementation of A2-shaped WaveNets

#define NAM_SAMPLE_FLOAT 1

#include "cpp_test_base.h"
#include <fstream>

// NAM is built as a unity build, since the cpp engine compiles a single file
#include "NAM/activations.cpp"
#include "NAM/container.cpp"
#include "NAM/conv1d.cpp"
#include "NAM/convnet.cpp"
#include "NAM/dsp.cpp"
#include "NAM/get_dsp.cpp"
#include "NAM/linear.cpp"
#include "NAM/lstm.cpp"
#include "NAM/nam_file.cpp"
#include "NAM/ring_buffer.cpp"
#include "NAM/sequential.cpp"
#include "NAM/util.cpp"
#include "NAM/wav.cpp"
#include "NAM/wavenet/model.cpp"
#include "NAM/wavenet/slimmable.cpp"
#include "NAM/wavenet/a2_fast.cpp"      // empty unless NAM_ENABLE_A2_FAST is defined, as NAM's CMake does by default

#define STRINGIZE(x) #x
#define STRINGIZE_VALUE_OF(x) STRINGIZE(x)

#ifndef PREWARM
 #define PREWARM 1
#endif

#ifndef BLOCK_SIZE
 #define BLOCK_SIZE 32
#endif

#ifndef FAST_TANH
 #define FAST_TANH 0
#endif

struct test : cpp_test_base<INPUTS, OUTPUTS>
{
    test()
    {
        if (FAST_TANH)
            nam::activations::Activation::enable_fast_tanh();
        else
            nam::activations::Activation::disable_fast_tanh();

        nam::DspLoadOptions options;
        options.prewarm = false;
        model = nam::get_dsp (std::filesystem::path (STRINGIZE_VALUE_OF (MODEL)), options);
        model->SetPrewarmOnReset (PREWARM != 0);
    }

    void initialise (int32_t sessionID, double frequency)
    {
        _sessionID = sessionID;
        _frequency = frequency;
        model->Reset (frequency, BLOCK_SIZE);

       #ifdef SLIMMABLE_SIZES
        std::ifstream file (STRINGIZE_VALUE_OF (SLIMMABLE_SIZES));
        slimmableSizes.clear();

        // Read into plain values here, since advance() mustn't allocate
        for (const auto& size : nlohmann::json::parse (file))
            slimmableSizes.push_back ({ size.at ("frameOffset").get<int64_t>(), size.at ("event").get<double>() });
       #endif
    }

    void advance (int32_t frames)
    {
        static_assert (INPUTS == 1 && OUTPUTS == 1, "Only mono models are supported so far");
        assert (frames <= BLOCK_SIZE);

        for (auto& size : slimmableSizes)
        {
            assert (size.frame <= framesProcessed || size.frame >= framesProcessed + frames);

            if (size.frame == framesProcessed)
                dynamic_cast<nam::SlimmableModel&> (*model).SetSlimmableSize (size.value);
        }

        float* inputs[] = { in };
        float* outputs[] = { out };
        model->process (inputs, outputs, frames);
        framesProcessed += frames;
    }

    std::unique_ptr<nam::DSP> model;
    struct SlimmableSize
    {
        int64_t frame;
        double value;
    };

    std::vector<SlimmableSize> slimmableSizes;
    int64_t framesProcessed = 0;
};
