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
//  The Cmajor project is subject to commercial or open-source licensing.
//  You may use it under the terms of the GPLv3 (see www.gnu.org/licenses), or
//  visit https://cmajor.dev to learn about our commercial licence options.
//
//  CMAJOR IS PROVIDED "AS IS" WITHOUT ANY WARRANTY, AND ALL WARRANTIES, WHETHER
//  EXPRESSED OR IMPLIED, INCLUDING MERCHANTABILITY AND FITNESS FOR PURPOSE, ARE
//  DISCLAIMED.

namespace cmaj::transformations
{

struct ProcessorPropertyReplacementState
{
    size_t propertiesReplaced = 0;
    ptr<AST::VariableDeclaration> frequencyVariable, sessionIDVariable;
};

static inline ProcessorPropertyReplacementState replaceProcessorProperties (AST::Program& program,
                                                                            double maxFrequency,
                                                                            double frequency,
                                                                            bool useDynamicSampleRate)
{
    struct ReplaceProcessorProperties  : public passes::PassAvoidingGenericFunctionsAndModules
    {
        using super = PassAvoidingGenericFunctionsAndModules;
        using super::visit;

        ReplaceProcessorProperties (AST::Program& p, AST::ProcessorBase& mainProcessor, double maxFreq, double freq)
            : super (p), maxFrequency (maxFreq), frequency (freq)
        {
            state.sessionIDVariable = AST::getOrCreateStateVariable (mainProcessor, "_sessionID", allocator.int32Type,
                                                                     allocator.createConstantInt32 (0));
            state.sessionIDVariable->isExternal = true;

            if (frequency == 0)
            {
                state.frequencyVariable = AST::getOrCreateStateVariable (mainProcessor, "_frequency", allocator.float64Type,
                                                                         allocator.createConstantFloat64 (0));
                state.frequencyVariable->isExternal = true;
            }
        }

        CMAJ_DO_NOT_VISIT_CONSTANTS

        const double maxFrequency, frequency;
        AST::NodeClockRate nodeRate;
        ProcessorPropertyReplacementState state;

        void visit (AST::GraphNode& node) override
        {
            auto old = nodeRate;
            nodeRate = nodeRate.getRateOfChild (node);
            super::visit (node);
            nodeRate = old;
        }

        void visit (AST::ProcessorProperty& pp) override
        {
            switch (pp.property.get())
            {
                case AST::ProcessorPropertyEnum::Enum::id:
                    return;

                case AST::ProcessorPropertyEnum::Enum::session:
                    pp.replaceWith (AST::createVariableReference (pp.context, *state.sessionIDVariable));
                    state.propertiesReplaced++;
                    return;

                case AST::ProcessorPropertyEnum::Enum::latency:
                    pp.replaceWith (allocator.createConstantInt32 (pp.context.location, static_cast<int32_t> (pp.getParentProcessor().getLatency())));
                    state.propertiesReplaced++;
                    return;

                case AST::ProcessorPropertyEnum::Enum::frequency:
                    if (auto fixedFrequency = nodeRate.getConstantFrequency())
                    {
                        pp.replaceWith (allocator.createConstantFloat64 (pp.context.location, *fixedFrequency));
                    }
                    else if (frequency != 0)
                    {
                        pp.replaceWith (allocator.createConstantFloat64 (pp.context.location, nodeRate.multiplier * frequency));
                    }
                    else
                    {
                        auto& freq = AST::createVariableReference (pp.context, *state.frequencyVariable);
                        auto& multiplier = allocator.createConstantFloat64 (nodeRate.multiplier);
                        pp.replaceWith (AST::createMultiply (pp.context, multiplier, freq));
                    }

                    state.propertiesReplaced++;
                    return;

                case AST::ProcessorPropertyEnum::Enum::period:
                    if (auto fixedFrequency = nodeRate.getConstantFrequency())
                    {
                        pp.replaceWith (allocator.createConstantFloat64 (pp.context.location, 1.0 / *fixedFrequency));
                    }
                    else if (frequency != 0)
                    {
                        pp.replaceWith (allocator.createConstantFloat64 (pp.context.location, 1.0 / (nodeRate.multiplier * frequency)));
                    }
                    else
                    {
                        auto& freq = AST::createVariableReference (pp.context, *state.frequencyVariable);
                        auto& multiplier = allocator.createConstantFloat64 (nodeRate.multiplier);
                        pp.replaceWith (AST::createDivide (pp.context, allocator.createConstantFloat64 (1.0),
                                                                       AST::createMultiply(pp.context, multiplier, freq)));
                    }

                    state.propertiesReplaced++;
                    return;

                case AST::ProcessorPropertyEnum::Enum::maxFrequency:
                    if (auto fixedFrequency = nodeRate.getConstantFrequency())
                    {
                        pp.replaceWith (allocator.createConstantFloat64 (pp.context.location, *fixedFrequency));
                    }
                    else if (maxFrequency != 0)
                    {
                        pp.replaceWith (allocator.createConstantFloat64 (pp.context.location, nodeRate.multiplier * maxFrequency));
                    }
                    else
                    {
                        auto& freq = AST::createVariableReference (pp.context, *state.frequencyVariable);
                        auto& multiplier = allocator.createConstantFloat64 (nodeRate.multiplier);
                        pp.replaceWith (AST::createMultiply (pp.context, multiplier, freq));
                    }

                    state.propertiesReplaced++;
                    return;

                default:
                    CMAJ_ASSERT_FALSE;
                    break;
            }
        }
    };

    if (useDynamicSampleRate)
        frequency = 0;
    else if (frequency == 0)
        throwError (Errors::unsupportedSampleRate());

    auto& mainProcessor = program.getMainProcessor();
    ReplaceProcessorProperties visitor (program, mainProcessor, maxFrequency, frequency);
    visitor.visitObject (mainProcessor);

    return visitor.state;
}

//==============================================================================
/// Works out which nodes with a fixed frequency need their streams resampling, and
/// records the frequency of their parent graph. The nominal frequency is used to
/// calculate latency when the real frequency is only known at runtime.
static inline void prepareFixedFrequencyNodes (AST::Program& program, double nominalFrequency, double maxFrequency, bool useDynamicSampleRate)
{
    struct PrepareFixedFrequencyNodes  : public passes::PassAvoidingGenericFunctionsAndModules
    {
        using super = PassAvoidingGenericFunctionsAndModules;
        using super::visit;

        PrepareFixedFrequencyNodes (AST::Program& p, double f, double maxF, bool dynamic)
            : super (p), nominalFrequency (f), maxFrequency (maxF), useDynamicSampleRate (dynamic) {}

        CMAJ_DO_NOT_VISIT_CONSTANTS

        const double nominalFrequency, maxFrequency;
        const bool useDynamicSampleRate;
        AST::NodeClockRate nodeRate;

        void visit (AST::GraphNode& node) override
        {
            node.parentFrequencyMultiplier = 0;
            node.nominalParentFrequency = 0;
            node.minParentFrequency = 0;
            node.maxParentFrequency = 0;

            if (auto nodeFrequency = node.getFixedFrequency(); nodeFrequency && *nodeFrequency > 0)
            {
                if (auto parentFrequency = nodeRate.getConstantFrequency())
                {
                    if (*parentFrequency != *nodeFrequency)
                        node.nominalParentFrequency = *parentFrequency;
                }
                else if (useDynamicSampleRate)
                {
                    node.parentFrequencyMultiplier = nodeRate.multiplier;
                    node.nominalParentFrequency = nominalFrequency != 0 ? nodeRate.multiplier * nominalFrequency
                                                                        : *nodeFrequency;
                    node.minParentFrequency = std::min (node.nominalParentFrequency.get(), nodeRate.multiplier * 8000.0);
                    node.maxParentFrequency = std::max (node.nominalParentFrequency.get(), nodeRate.multiplier * maxFrequency);
                }
                else if (nodeRate.multiplier * nominalFrequency != *nodeFrequency)
                {
                    node.parentFrequencyMultiplier = nodeRate.multiplier;
                    node.nominalParentFrequency = nodeRate.multiplier * nominalFrequency;
                }

                if (node.needsResampling() && node.minParentFrequency == 0)
                {
                    node.minParentFrequency = node.nominalParentFrequency.get();
                    node.maxParentFrequency = node.nominalParentFrequency.get();
                }
            }

            auto old = nodeRate;
            nodeRate = nodeRate.getRateOfChild (node);
            super::visit (node);
            nodeRate = old;
        }
    };

    PrepareFixedFrequencyNodes visitor (program, nominalFrequency, maxFrequency, useDynamicSampleRate);
    visitor.visitObject (program.getMainProcessor());
}

}
