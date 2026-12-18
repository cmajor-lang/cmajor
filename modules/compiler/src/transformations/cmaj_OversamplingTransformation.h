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

using EndpointInterpolationStrategy = std::unordered_map<const AST::EndpointDeclaration*, AST::InterpolationTypeEnum::Enum>;

struct OversamplingTransformation
{
    //==============================================================================
    struct Interpolator
    {
        Interpolator (AST::ProcessorBase& p, const AST::EndpointDeclaration& e, int32_t f)
            : processor (p), endpoint (e), factor (f), frameType (endpoint.getSingleDataType()), arraySize (endpoint.getArraySize())
        {
        }

        virtual ~Interpolator() = default;

        virtual void populateReset (AST::ScopeBlock& block, AST::ValueBase& stateParam) = 0;
        virtual void addInputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& source) = 0;
        virtual void getInterpolatedOutputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& target) = 0;

        std::string getEndpointStateValuesName() const
        {
            return "_" + std::string (endpoint.getName());
        }

        const AST::TypeBase& convertTypeWithArraySize (const AST::TypeBase& t)
        {
            if (! arraySize)
                return t;

            return AST::createArrayOfType (processor, t, *arraySize);
        }

        AST::ValueBase& getArrayElement (const AST::ScopeBlock& block, AST::ValueBase& v, int i)
        {
            if (! arraySize)
                return v;

            return AST::createGetElement (block.context, v, i);
        }

        int getArrayElements()
        {
            return arraySize ? *arraySize : 1;
        }

        AST::ProcessorBase& processor;
        const AST::EndpointDeclaration& endpoint;
        const int32_t factor;
        const AST::TypeBase& frameType;
        std::optional<int> arraySize;
    };

    //==============================================================================
    struct LinearUpsampler  : public Interpolator
    {
        LinearUpsampler (AST::ProcessorBase& p, const AST::EndpointDeclaration& e, int32_t f) : Interpolator (p, e, f)
        {
            auto& stateType = EventHandlerUtilities::getOrCreateStateStructType (processor);

            stateType.addMember (getEndpointStateValuesName(), convertTypeWithArraySize (frameType));
            stateType.addMember (getEndpointStateStepName(), convertTypeWithArraySize (frameType));
        }

        void populateReset (AST::ScopeBlock& block, AST::ValueBase& stateParam) override
        {
            AST::addAssignment (block,
                                AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()),
                                block.context.allocator.createConstantFloat32 (0.0f));

            AST::addAssignment (block,
                                AST::createGetStructMember (block.context, stateParam, getEndpointStateStepName()),
                                block.context.allocator.createConstantFloat32 (0.0f));
        }

        void addInputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& source) override
        {
            for (int i = 0; i < getArrayElements(); i++)
            {
                auto& diff = AST::createSubtract (block.context,
                                                  getArrayElement (block, source, i),
                                                  getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()), i));

                auto& step = AST::createMultiply (block.context, diff, block.context.allocator.createConstantFloat32 (1.0f / (float) factor));

                block.addStatement (AST::createAssignment (block.context,
                                                           getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateStepName()), i),
                                                           step));
            }
        }

        void getInterpolatedOutputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& target) override
        {
            block.addStatement (AST::createAssignment (block.context,
                                                       target,
                                                       AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName())));

            for (int i = 0; i < getArrayElements(); i++)
            {
                block.addStatement (AST::createAssignment (block.context,
                                                           getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()), i),
                                                           AST::createAdd (block.context,
                                                                           getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()), i),
                                                                           getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateStepName()), i))));
            }

        }

    private:
        std::string getEndpointStateStepName() const
        {
            return "_" + std::string (endpoint.getName()) + "Step";
        }
    };

    //==============================================================================
    struct ValueLatch  : public Interpolator
    {
        ValueLatch (AST::ProcessorBase& p, const AST::EndpointDeclaration& e, int32_t f) : Interpolator (p, e, f)
        {
            auto& stateType = EventHandlerUtilities::getOrCreateStateStructType (processor);

            stateType.addMember (getEndpointStateValuesName(), convertTypeWithArraySize (frameType));
        }

        void populateReset (AST::ScopeBlock& block, AST::ValueBase& stateParam) override
        {
            AST::addAssignment (block,
                                AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()),
                                block.context.allocator.createConstantFloat32 (0.0f));
        }

        void addInputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& source) override
        {
            block.addStatement (AST::createAssignment (block.context,
                                                       AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()),
                                                       source));
        }

        void getInterpolatedOutputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& target) override
        {
            block.addStatement (AST::createAssignment (block.context,
                                                       target,
                                                       AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName())));
        }
    };

    //==============================================================================
    struct SincBase : public Interpolator
    {
        SincBase (AST::ProcessorBase& p, const AST::EndpointDeclaration& e, int32_t f) : Interpolator (p, e, f)
        {
            CMAJ_ASSERT (frameType.isFloatOrVectorOfFloat());

            sincStruct = getOrCreateSincStruct();
            interpolateFn = getOrCreateInterpolateFn();
            decimateFn = getOrCreateDecimateFn();

            interpolationStages = static_cast<int> (0.5 + std::log (f) / std::log (2.0));
        }

        void populateReset (AST::ScopeBlock& block, AST::ValueBase& stateParam) override
        {
            auto& zeroValue = block.context.allocate<AST::ConstantAggregate>();
            zeroValue.type.createReferenceTo (getOrCreateSincStruct());

            for (int i = 0; i < interpolationStages; i++)
            {
                auto& filterMember = AST::createGetElement (block, AST::createGetStructMember (block.context, stateParam, getFilterStateMemberName()), i);

                AST::addAssignment (block, filterMember, zeroValue);
            }
        }

        AST::PooledString getFrameTypeName (const std::string& prefix)
        {
            CMAJ_ASSERT (frameType.isPrimitive() || frameType.isVector());

            std::string name = prefix;

            if (auto vectorType = frameType.getAsVectorType())
                name = name + std::string (vectorType->getElementType().getName()) + "_" + std::to_string (vectorType->getVectorSize());
            else
                name = name + std::string (frameType.getName());

            return processor.getStringPool().get (name);
        }

        AST::TypeBase& getOrCreateSincStruct()
        {
            auto typeName = getFrameTypeName ("_Sinc_");

            if (auto t = processor.findStruct (typeName))
                return *t;

            auto& t = AST::createStruct (processor, typeName);

            t.addMember ("a0", frameType);
            t.addMember ("a1", frameType);
            t.addMember ("a2", frameType);
            t.addMember ("a3", frameType);

            t.addMember ("b0", frameType);
            t.addMember ("b1", frameType);
            t.addMember ("b2", frameType);
            t.addMember ("b3", frameType);

            return t;
        }

        AST::ValueBase& createMultiplyAdd (AST::ScopeBlock& block, std::string_view name, AST::ValueBase& filter, std::string_view a, AST::ValueBase& b, std::string_view c, float f)
        {
            auto& sub = AST::createSubtract (block.context, b, AST::createGetStructMember (block.context, filter, c));
            auto& multiply = AST::createMultiply (block.context, sub, block.context.allocator.createConstantFloat32 (f));

            return AST::createLocalVariableRef (block, name, frameType,
                                                AST::createAdd (block.context, AST::createGetStructMember (block.context, filter, a), multiply));
        }

        AST::Function& getOrCreateInterpolateFn()
        {
            auto functionName = getFrameTypeName ("_SincInterpolate_");

            if (auto fn = processor.findFunction (functionName, 4))
                return *fn;

            auto& fn = AST::createFunctionInModule (processor, processor.context.allocator.createVoidType(), functionName);

            auto filterParam  = AST::addFunctionParameter (fn, getOrCreateSincStruct(), "filter", true, false);
            auto inParam      = AST::addFunctionParameter (fn, frameType, "in", false, false);
            auto out1Param    = AST::addFunctionParameter (fn, frameType, "out1", true, false);
            auto out2Param    = AST::addFunctionParameter (fn, frameType, "out2", true, false);

            auto& mainBlock = *fn.getMainBlock();

            auto& a1 = createMultiplyAdd (mainBlock, "a1", filterParam, "a0", inParam,  "a1", 0.039151597734460045f);
            auto& a2 = createMultiplyAdd (mainBlock, "a2", filterParam, "a1", a1,       "a2", 0.3026468483284934f);
            auto& a3 = createMultiplyAdd (mainBlock, "a3", filterParam, "a2", a2,       "a3", 0.6746159185469639f);

            auto& b1 = createMultiplyAdd (mainBlock, "b1", filterParam, "b0", inParam,  "b1", 0.1473771136010466f);
            auto& b2 = createMultiplyAdd (mainBlock, "b2", filterParam, "b1", b1,       "b2",  0.48246854276970014f);
            auto& b3 = createMultiplyAdd (mainBlock, "b3", filterParam, "b2", b2,       "b3", 0.8830050257693731f);

            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a0"), inParam);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a1"), a1);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a2"), a2);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a3"), a3);

            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b0"), inParam);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b1"), b1);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b2"), b2);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b3"), b3);

            AST::addAssignment (mainBlock, out1Param, a3);
            AST::addAssignment (mainBlock, out2Param, b3);

            return fn;
        }

        AST::Function& getOrCreateDecimateFn()
        {
            auto functionName = getFrameTypeName ("_SincDecimate_");

            if (auto fn = processor.findFunction (functionName, 4))
                return *fn;

            auto& fn = AST::createFunctionInModule (processor, processor.context.allocator.createVoidType(), functionName);

            auto filterParam  = AST::addFunctionParameter (fn, getOrCreateSincStruct(), "state", true, false);
            auto in1Param     = AST::addFunctionParameter (fn, frameType, "in1", false, false);
            auto in2Param     = AST::addFunctionParameter (fn, frameType, "in2", false, false);
            auto outParam     = AST::addFunctionParameter (fn, frameType, "out", true, false);

            auto& mainBlock = *fn.getMainBlock();

            auto& a1 = createMultiplyAdd (mainBlock, "a1", filterParam, "a0", in2Param, "a1", 0.039151597734460045f);
            auto& a2 = createMultiplyAdd (mainBlock, "a2", filterParam, "a1", a1,       "a2", 0.3026468483284934f);
            auto& a3 = createMultiplyAdd (mainBlock, "a3", filterParam, "a2", a2,       "a3", 0.6746159185469639f);

            auto& b1 = createMultiplyAdd (mainBlock, "b1", filterParam, "b0", in1Param, "b1", 0.1473771136010466f);
            auto& b2 = createMultiplyAdd (mainBlock, "b2", filterParam, "b1", b1,       "b2",  0.48246854276970014f);
            auto& b3 = createMultiplyAdd (mainBlock, "b3", filterParam, "b2", b2,       "b3", 0.8830050257693731f);

            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a0"), in2Param);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a1"), a1);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a2"), a2);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "a3"), a3);

            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b0"), in1Param);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b1"), b1);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b2"), b2);
            AST::addAssignment (mainBlock, AST::createGetStructMember (mainBlock.context, filterParam, "b3"), b3);

            auto& sum = AST::createAdd (mainBlock.context, a3, b3);
            auto& product = AST::createMultiply (mainBlock.context, sum, mainBlock.context.allocator.createConstantFloat32 (0.5f));

            AST::addAssignment (mainBlock, outParam, product);

            return fn;
        }

    protected:
        std::string getIndexStateMemberName() const
        {
            return getEndpointStateValuesName() + "_index";
        }

        std::string getFilterStateMemberName() const
        {
            return getEndpointStateValuesName() + "_filter";
        }

        int interpolationStages;
        ptr<AST::TypeBase> sincStruct;
        ptr<AST::Function> interpolateFn, decimateFn;
    };

    //==============================================================================
    struct SincUpsampler   : public SincBase
    {
        SincUpsampler (AST::ProcessorBase& p, const AST::EndpointDeclaration& e, int32_t f) : SincBase (p, e, f)
        {
            auto& stateType = EventHandlerUtilities::getOrCreateStateStructType (processor);

            auto& arrayType = AST::createArrayOfType (processor, frameType, factor);
            stateType.addMember (getEndpointStateValuesName(), convertTypeWithArraySize (arrayType));
            stateType.addMember (getFilterStateMemberName(), convertTypeWithArraySize (AST::createArrayOfType (processor, *sincStruct, interpolationStages)));
            stateType.addMember (getIndexStateMemberName(), p.context.allocator.createInt32Type());
        }

        void addInputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& source) override
        {
            int stage = 0;
            int step = factor / 2;

            while (stage < interpolationStages)
            {
                int frame = 0;

                while (frame < factor)
                {
                    int arrayElements = getArrayElements();

                    for (int i = 0; i < arrayElements; i++)
                    {
                        auto& structMember  = getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()), i);
                        auto& filterMember = getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getFilterStateMemberName()), i);

                        auto& target1 = AST::createGetElement (block.context, structMember, frame);
                        auto& target2 = AST::createGetElement (block.context, structMember, frame + step);
                        auto& filter  = AST::createGetElement (block.context, filterMember, stage);

                        block.addStatement (AST::createFunctionCall (block.context,
                                                                     *interpolateFn,
                                                                     filter,
                                                                     (stage == 0) ? getArrayElement (block, source, i) : target1,
                                                                     target1,
                                                                     target2));
                    }

                    frame += (step * 2);
                }

                stage++;
                step /= 2;
            }

            AST::addAssignment (block,
                                AST::createGetStructMember (block.context, stateParam, getIndexStateMemberName()),
                                block.context.allocator.createConstantInt32 (0));
        }


        void getInterpolatedOutputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& target) override
        {
            int arrayElements = getArrayElements();

            for (int i = 0; i < arrayElements; i++)
            {
                AST::addAssignment (block,
                                    getArrayElement (block, target, i),
                                    AST::createGetElement (block.context,
                                                           getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()), i),
                                                           AST::createGetStructMember (block.context, stateParam, getIndexStateMemberName())));
            }

            block.addStatement (AST::createPreInc (block.context,
                                                   AST::createGetStructMember (block.context, stateParam, getIndexStateMemberName())));
        }
    };

    //==============================================================================
    struct SincDownsampler   : public SincBase
    {
        SincDownsampler (AST::ProcessorBase& p, const AST::EndpointDeclaration& e, int32_t f) : SincBase (p, e, f)
        {
            auto& stateType = EventHandlerUtilities::getOrCreateStateStructType (processor);

            auto& arrayType = AST::createArrayOfType (processor, frameType, factor);
            stateType.addMember (getEndpointStateValuesName(), convertTypeWithArraySize (arrayType));
            stateType.addMember (getFilterStateMemberName(), convertTypeWithArraySize (AST::createArrayOfType (processor, *sincStruct, interpolationStages)));
            stateType.addMember (getIndexStateMemberName(), p.context.allocator.createInt32Type());
        }

        void addInputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& source) override
        {
            int arrayElements = getArrayElements();

            for (int i = 0; i < arrayElements; i++)
            {
                AST::addAssignment (block,
                                    AST::createGetElement (block.context,
                                                           getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()), i),
                                                           AST::createGetStructMember (block.context, stateParam, getIndexStateMemberName())),
                                    getArrayElement (block, source, i));
            }

            block.addStatement (AST::createPreInc (block.context,
                                                   AST::createGetStructMember (block.context, stateParam, getIndexStateMemberName())));
        }

        void getInterpolatedOutputValue (AST::ScopeBlock& block, AST::ValueBase& stateParam, AST::ValueBase& target) override
        {
            int stage = 0;
            int step = 1;

            while (stage < interpolationStages)
            {
                int frame = 0;

                while (frame < factor)
                {
                    int arrayElements = getArrayElements();

                    for (int i = 0; i < arrayElements; i++)
                    {
                        auto& structMember  = getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getEndpointStateValuesName()), i);
                        auto& filterMember = getArrayElement (block, AST::createGetStructMember (block.context, stateParam, getFilterStateMemberName()), i);

                        auto& source1 = AST::createGetElement (block.context, structMember, frame);
                        auto& source2 = AST::createGetElement (block.context, structMember, frame + step);
                        auto& filter  = AST::createGetElement (block.context, filterMember, stage);

                        block.addStatement (AST::createFunctionCall (block.context,
                                                                     *decimateFn,
                                                                     filter,
                                                                     source1,
                                                                     source2,
                                                                     (stage == (interpolationStages - 1)) ? getArrayElement (block, target, i) : source1));
                    }

                    frame += (step * 2);
                }

                stage++;
                step *= 2;
            }

            AST::addAssignment (block,
                                AST::createGetStructMember (block.context, stateParam, getIndexStateMemberName()),
                                block.context.allocator.createConstantInt32 (0));
        }
    };

    //==============================================================================
    static std::unique_ptr<Interpolator> buildInterpolator (AST::ProcessorBase& processor,
                                                            AST::EndpointDeclaration& endpoint,
                                                            AST::InterpolationTypeEnum::Enum strategy,
                                                            int32_t oversampleFactor, int32_t undersampleFactor)
    {
        if (endpoint.isOutput())
            std::swap (oversampleFactor, undersampleFactor);

        if (oversampleFactor > 1)
        {
            switch (strategy)
            {
                case AST::InterpolationTypeEnum::Enum::fast:
                case AST::InterpolationTypeEnum::Enum::linear:  return std::make_unique<LinearUpsampler> (processor, endpoint, oversampleFactor);

                case AST::InterpolationTypeEnum::Enum::none:
                case AST::InterpolationTypeEnum::Enum::latch:   return std::make_unique<ValueLatch> (processor, endpoint, oversampleFactor);

                case AST::InterpolationTypeEnum::Enum::best:
                case AST::InterpolationTypeEnum::Enum::sinc:    return std::make_unique<SincUpsampler> (processor, endpoint, oversampleFactor);

                default:
                    CMAJ_ASSERT_FALSE;
            }
        }
        else
        {
            switch (strategy)
            {
                case AST::InterpolationTypeEnum::Enum::none:
                case AST::InterpolationTypeEnum::Enum::fast:
                case AST::InterpolationTypeEnum::Enum::latch:
                case AST::InterpolationTypeEnum::Enum::linear:  return std::make_unique<ValueLatch> (processor, endpoint, undersampleFactor);

                case AST::InterpolationTypeEnum::Enum::best:
                case AST::InterpolationTypeEnum::Enum::sinc:    return std::make_unique<SincDownsampler> (processor, endpoint, undersampleFactor);

                default:
                    CMAJ_ASSERT_FALSE;
            }
        }

        return {};
    }

    //==============================================================================
    using InitialiserFunction = std::function<void(AST::ScopeBlock&, AST::VariableRefGenerator stateParam, AST::VariableRefGenerator frequencyParam)>;

    /// Creates a processor which wraps the original one, with the same endpoints, and
    /// an _initialise function which also calls the optional extraInitialisation function
    static AST::ProcessorBase& createWrapperProcessor (AST::ProcessorBase& originalProcessor,
                                                      const InitialiserFunction& extraInitialisation)
    {
        auto hasIndexMember = EventHandlerUtilities::getOrCreateStateStructType (originalProcessor).hasMember (EventHandlerUtilities::getInstanceIndexMemberName());
        auto hasIdParameter = EventHandlerUtilities::getOrCreateStateStructType (originalProcessor).hasMember (EventHandlerUtilities::getIdMemberName());

        auto& processor = cloneProcessor (originalProcessor, "_src_" + std::string (originalProcessor.getName()), false);
        auto& stateType = EventHandlerUtilities::getOrCreateStateStructType (processor);
        auto& ioType = EventHandlerUtilities::getOrCreateIoStructType (processor);

        // Populate ioType
        {
            auto& wrappedIoType = EventHandlerUtilities::getOrCreateIoStructType (originalProcessor);

            for (size_t i = 0; i < wrappedIoType.getFixedSizeAggregateNumElements(); ++i)
                ioType.addMember (wrappedIoType.getMemberName (i), *wrappedIoType.getAggregateElementType (i));
        }

        // Add value types to state
        for (auto& endpoint : processor.endpoints.iterateAs<AST::EndpointDeclaration>())
        {
            if (endpoint.isValue())
            {
                auto stateMemberName = cmaj::StreamUtilities::getEndpointStateMemberName (endpoint);

                if (! stateType.hasMember (stateMemberName))
                    stateType.addMember (stateMemberName, endpoint.getSingleDataType());
            }
        }

        if (hasIndexMember)
            stateType.addMember (EventHandlerUtilities::getInstanceIndexMemberName(), processor.context.allocator.createInt32Type());

        if (hasIdParameter)
            stateType.addMember (EventHandlerUtilities::getIdMemberName(), processor.context.allocator.createInt32Type());

        // _initialise
        auto originalInitFunction = originalProcessor.findSystemInitFunction();

        if (originalInitFunction || hasIndexMember || hasIdParameter || extraInitialisation)
        {
            auto& initialise      = AST::createFunctionInModule (processor, processor.context.allocator.voidType, processor.getStrings().systemInitFunctionName);
            auto stateParam       = AST::addFunctionParameter (initialise, stateType, "_state", true, false);
            auto processorIDParam = AST::addFunctionParameter (initialise, initialise.context.allocator.int32Type,   processor.getStrings().initFnProcessorIDParamName, true);
            auto sessionIDParam   = AST::addFunctionParameter (initialise, initialise.context.allocator.int32Type,   processor.getStrings().initFnSessionIDParamName);
            auto frequencyParam   = AST::addFunctionParameter (initialise, initialise.context.allocator.float64Type, processor.getStrings().initFnFrequencyParamName);

            auto mainBlock = initialise.getMainBlock();

            if (hasIndexMember)
                mainBlock->addStatement (AST::createAssignment (initialise.context,
                                                                AST::createGetStructMember (initialise.context, AST::createGetStructMember (initialise.context, stateParam, "_state"), EventHandlerUtilities::getInstanceIndexMemberName()),
                                                                AST::createGetStructMember (initialise.context, stateParam, EventHandlerUtilities::getInstanceIndexMemberName())));

            if (hasIdParameter)
                mainBlock->addStatement (AST::createAssignment (initialise.context,
                                                                AST::createGetStructMember (initialise.context, AST::createGetStructMember (initialise.context, stateParam, "_state"), EventHandlerUtilities::getIdMemberName()),
                                                                AST::createGetStructMember (initialise.context, stateParam, EventHandlerUtilities::getIdMemberName())));

            if (originalInitFunction)
                mainBlock->addStatement (AST::createFunctionCall (initialise.context, *originalInitFunction,
                                                                  AST::createGetStructMember (initialise.context, stateParam, "_state"),
                                                                  processorIDParam,
                                                                  sessionIDParam,
                                                                  frequencyParam));

            if (extraInitialisation)
                extraInitialisation (*mainBlock, stateParam, frequencyParam);
        }

        return processor;
    }

    static void copyInputValuesToWrappedState (AST::ProcessorBase& processor, AST::ScopeBlock& block, AST::VariableRefGenerator stateParam)
    {
        for (auto& endpoint : processor.endpoints.iterateAs<AST::EndpointDeclaration>())
        {
            if (endpoint.isInput && endpoint.isValue())
            {
                auto memberName = cmaj::StreamUtilities::getEndpointStateMemberName (endpoint);

                block.addStatement (AST::createAssignment (block.context,
                                                           AST::createGetStructMember (block.context, AST::createGetStructMember (block.context, stateParam, "_state"), memberName),
                                                           AST::createGetStructMember (block.context, stateParam, memberName)));
            }
        }
    }

    static void copyOutputValuesFromWrappedState (AST::ProcessorBase& processor, AST::ScopeBlock& block, AST::VariableRefGenerator stateParam)
    {
        for (auto& endpoint : processor.endpoints.iterateAs<AST::EndpointDeclaration>())
        {
            if (endpoint.isOutput() && endpoint.isValue())
            {
                auto memberName = cmaj::StreamUtilities::getEndpointStateMemberName (endpoint);

                block.addStatement (AST::createAssignment (block.context,
                                                           AST::createGetStructMember (block.context, stateParam, memberName),
                                                           AST::createGetStructMember (block.context, AST::createGetStructMember (block.context, stateParam, "_state"), memberName)));
            }
        }
    }

    //==============================================================================
    static AST::ProcessorBase& buildOversamplingTransform (AST::ProcessorBase& originalProcessor,
                                                           const EndpointInterpolationStrategy& endpointInterpolationStrategy,
                                                           int32_t oversampleFactor, int32_t undersampleFactor)
    {
        auto& processor = createWrapperProcessor (originalProcessor, {});
        auto& stateType = EventHandlerUtilities::getOrCreateStateStructType (processor);
        auto& ioType = EventHandlerUtilities::getOrCreateIoStructType (processor);

        // Build interpolators for our stream endpoints
        std::vector<std::unique_ptr<Interpolator>> interpolators;

        for (auto& endpoint : processor.endpoints.iterateAs<AST::EndpointDeclaration>())
            if (endpoint.isStream())
                interpolators.push_back (buildInterpolator (processor,
                                                            endpoint,
                                                            getStrategyForEndpoint (endpointInterpolationStrategy, endpoint, (oversampleFactor > 1)),
                                                            oversampleFactor,
                                                            undersampleFactor));

        // reset() definition
        {
            auto& reset     = AST::createFunctionInModule (processor, processor.context.allocator.voidType, processor.getStrings().resetFunctionName);
            auto stateParam = AST::addFunctionParameter (reset, stateType, "_state", true, false);

            auto& mainBlock = *reset.getMainBlock();

            for (auto& interpolator : interpolators)
                interpolator->populateReset (mainBlock, stateParam);

            if (auto fn = originalProcessor.findResetFunction())
                mainBlock.addStatement (AST::createFunctionCall (mainBlock.context,
                                                                 *fn,
                                                                 AST::createGetStructMember (mainBlock.context, stateParam, "_state")));
        }

        // main() definition
        {
            auto& run = AST::createFunctionInModule (processor, processor.context.allocator.voidType, processor.getStrings().mainFunctionName);
            auto stateParam = AST::addFunctionParameter (run, stateType, "_state", true, false);
            auto ioParam    = AST::addFunctionParameter (run, ioType, "_io", true, false);

            auto& mainBlock = *run.getMainBlock();

            copyInputValuesToWrappedState (processor, mainBlock, stateParam);

            if (oversampleFactor > 1)
            {
                if (auto wrappedMainFunction = originalProcessor.findMainFunction())
                {
                    // Write inputs
                    for (auto& interpolator : interpolators)
                        if (interpolator->endpoint.isInput)
                            interpolator->addInputValue (mainBlock,
                                                         stateParam,
                                                         AST::createGetStructMember (mainBlock.context, ioParam, interpolator->endpoint.getName()));

                    for (int i = 0; i < oversampleFactor; i++)
                    {
                        auto& wrappedIO = AST::createLocalVariable (mainBlock, "io_" + std::to_string (i), EventHandlerUtilities::getOrCreateIoStructType (originalProcessor), {});

                        for (auto& interpolator : interpolators)
                            if (interpolator->endpoint.isInput)
                                interpolator->getInterpolatedOutputValue (mainBlock,
                                                                          stateParam,
                                                                          AST::createGetStructMember (mainBlock.context,
                                                                                                      AST::createVariableReference (mainBlock.context, wrappedIO),
                                                                                                      interpolator->endpoint.getName()));

                        mainBlock.addStatement (AST::createFunctionCall (mainBlock.context,
                                                                         *wrappedMainFunction,
                                                                         AST::createGetStructMember (mainBlock.context, stateParam, "_state"),
                                                                         AST::createVariableReference (mainBlock.context, wrappedIO)));

                        for (auto& interpolator : interpolators)
                            if (interpolator->endpoint.isOutput())
                                interpolator->addInputValue (mainBlock,
                                                             stateParam,
                                                             AST::createGetStructMember (mainBlock.context,
                                                                                         AST::createVariableReference (mainBlock.context, wrappedIO),
                                                                                         interpolator->endpoint.getName()));
                    }

                    for (auto& interpolator : interpolators)
                        if (interpolator->endpoint.isOutput())
                            interpolator->getInterpolatedOutputValue (mainBlock,
                                                                      stateParam,
                                                                      AST::createGetStructMember (mainBlock.context, ioParam, interpolator->endpoint.getName()));
                }
            }
            else
            {
                // Undersample, use latch for inputs, linear for outputs by default, track the frame as we need to occasionally call the wrapped main() function
                stateType.addMember ("_frame", processor.context.allocator.createInt32Type());

                // Write inputs
                for (auto& interpolator : interpolators)
                    if (interpolator->endpoint.isInput)
                        interpolator->addInputValue (mainBlock,
                                                     stateParam,
                                                     AST::createGetStructMember (mainBlock.context, ioParam, interpolator->endpoint.getName()));

                auto& calcFramesBlock = run.allocateChild<AST::ScopeBlock>();

                auto& ifStatement = AST::createIfStatement (mainBlock.context,
                                                            AST::createBinaryOp (mainBlock.context,
                                                                                 AST::BinaryOpTypeEnum::Enum::equals,
                                                                                 AST::createGetStructMember (mainBlock.context, stateParam, "_frame"),
                                                                                 mainBlock.context.allocator.createConstantInt32 (0)),
                                                            calcFramesBlock);

                // calcFramesBlock
                if (auto wrappedMainFunction = originalProcessor.findMainFunction())
                {
                    auto& wrappedIO = AST::createLocalVariable (calcFramesBlock, "ioCopy", EventHandlerUtilities::getOrCreateIoStructType (originalProcessor), {});

                    for (auto& interpolator : interpolators)
                        if (interpolator->endpoint.isInput)
                            interpolator->getInterpolatedOutputValue (calcFramesBlock, stateParam, AST::createGetStructMember (mainBlock.context,
                                                                                                                               AST::createVariableReference (calcFramesBlock.context, wrappedIO),
                                                                                                                               interpolator->endpoint.getName()));

                    calcFramesBlock.addStatement (AST::createFunctionCall (calcFramesBlock.context,
                                                                           *wrappedMainFunction,
                                                                           AST::createGetStructMember (calcFramesBlock.context, stateParam, "_state"),
                                                                           AST::createVariableReference (calcFramesBlock.context, wrappedIO)));

                    for (auto& interpolator : interpolators)
                        if (interpolator->endpoint.isOutput())
                            interpolator->addInputValue (calcFramesBlock,
                                                         stateParam,
                                                         AST::createGetStructMember (calcFramesBlock.context,
                                                                                     AST::createVariableReference (calcFramesBlock.context, wrappedIO),
                                                                                     interpolator->endpoint.getName()));
                }

                mainBlock.addStatement (ifStatement);

                for (auto& interpolator : interpolators)
                    if (interpolator->endpoint.isOutput())
                        interpolator->getInterpolatedOutputValue (mainBlock,
                                                                  stateParam,
                                                                  AST::createGetStructMember (mainBlock.context, ioParam, interpolator->endpoint.getName()));

                mainBlock.addStatement (AST::createPreInc (mainBlock.context,
                                                           AST::createGetStructMember (mainBlock.context, stateParam, "_frame")));

                mainBlock.addStatement (AST::createIfStatement (mainBlock.context,
                                                                AST::createBinaryOp (mainBlock.context,
                                                                                     AST::BinaryOpTypeEnum::Enum::equals,
                                                                                     AST::createGetStructMember (mainBlock.context, stateParam, "_frame"),
                                                                                     mainBlock.context.allocator.createConstantInt32 (undersampleFactor)),
                                                                AST::createAssignment (mainBlock.context,
                                                                                       AST::createGetStructMember (mainBlock.context, stateParam, "_frame"),
                                                                                       mainBlock.context.allocator.createConstantInt32(0))));
            }

            copyOutputValuesFromWrappedState (processor, mainBlock, stateParam);
        }

        return processor;
    }

    //==============================================================================
    /// Wraps a processor that runs at a fixed frequency. Each outer frame calls the wrapped
    /// main() as many times as needed to keep up, and resamples the stream endpoints.
    ///
    /// Time is counted in units of 1 / (outerRate * innerRate) seconds, so that an outer frame
    /// lasts innerRate units and an inner frame lasts outerRate units, and the phase is exact.
    /// Inputs are delayed by the reach of the input kernel, and outputs by one inner frame plus
    /// the reach of the output kernel.
    ///
    /// Latched and linearly interpolated streams keep a buffer of their last few frames, and read
    /// it at that delay. A sinc kernel spans a fixed number of frames at the slower of the two
    /// rates, so that it also acts as the anti-aliasing filter. On the side that runs at the
    /// slower rate, a stream keeps a history of frames, and each frame at the faster rate is
    /// a weighted sum of them. On the faster side, each frame adds its weighted value to
    /// accumulators for the frames of the slower side that it reaches. Either way the kernel is
    /// applied at whole frames of the slower rate apart, so all the weights come from one row
    /// of a table of kernel phases.
    static AST::ProcessorBase& buildFixedRateTransform (AST::ProcessorBase& originalProcessor,
                                                        const EndpointInterpolationStrategy& endpointInterpolationStrategy,
                                                        double innerFrequency,
                                                        double parentFrequencyMultiplier,
                                                        double parentFrequency,
                                                        double minParentFrequency,
                                                        double maxParentFrequency)
    {
        auto& allocator = originalProcessor.context.allocator;

        auto toRate = [] (double frequency)
        {
            return std::max (static_cast<int64_t> (1), static_cast<int64_t> (std::llround (frequency)));
        };

        auto innerRate = toRate (innerFrequency);
        auto constantParentRate = toRate (parentFrequency);

        auto inputMode  = getFixedRateModeForSide (endpointInterpolationStrategy, originalProcessor, true);
        auto outputMode = getFixedRateModeForSide (endpointInterpolationStrategy, originalProcessor, false);
        auto inputHalfWidth  = FixedRateResampling::hasFloatStreams (originalProcessor, true)  ? FixedRateResampling::getKernelHalfWidth (inputMode)  : 0;
        auto outputHalfWidth = FixedRateResampling::hasFloatStreams (originalProcessor, false) ? FixedRateResampling::getKernelHalfWidth (outputMode) : 0;

        // The buffers must hold the furthest frame that a read can reach at any of the possible parent rates
        auto inputBufferSize  = 3 + static_cast<int> (std::ceil (2.0 * inputHalfWidth  * std::max (1.0, maxParentFrequency / innerFrequency)));
        auto outputBufferSize = 3 + static_cast<int> (std::ceil (2.0 * outputHalfWidth * std::max (1.0, innerFrequency / minParentFrequency)));

        auto& processor = createWrapperProcessor (originalProcessor, [&] (AST::ScopeBlock& block, AST::VariableRefGenerator stateParam, AST::VariableRefGenerator frequencyParam)
        {
            auto member = [&] (std::string_view name) -> AST::ValueBase&
            {
                return AST::createGetStructMember (block.context, stateParam, name);
            };

            if (parentFrequencyMultiplier != 0)
            {
                auto& scaledFrequency = AST::createAdd (block.context,
                                                        AST::createMultiply (block.context, frequencyParam, allocator.createConstantFloat64 (parentFrequencyMultiplier)),
                                                        allocator.createConstantFloat64 (0.5));

                AST::addAssignment (block, member (getOuterRateMemberName()), AST::createCast (allocator.int64Type, scaledFrequency));

                block.addStatement (AST::createIfStatement (block.context,
                                                            AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::lessThan,
                                                                                 member (getOuterRateMemberName()), allocator.createConstantInt64 (1)),
                                                            AST::createAssignment (block.context, member (getOuterRateMemberName()),
                                                                                   allocator.createConstantInt64 (1))));
            }
            else
            {
                AST::addAssignment (block, member (getOuterRateMemberName()), allocator.createConstantInt64 (constantParentRate));
            }

            AST::addAssignment (block, member (getSlowPeriodMemberName()), member (getOuterRateMemberName()));

            block.addStatement (AST::createIfStatement (block.context,
                                                        AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::lessThan,
                                                                             member (getSlowPeriodMemberName()), allocator.createConstantInt64 (innerRate)),
                                                        AST::createAssignment (block.context, member (getSlowPeriodMemberName()),
                                                                               allocator.createConstantInt64 (innerRate))));

            AST::addAssignment (block, member (getInputReachMemberName()),
                                AST::createMultiply (block.context, member (getSlowPeriodMemberName()), allocator.createConstantInt64 (inputHalfWidth)));

            AST::addAssignment (block, member (getOutputReachMemberName()),
                                AST::createMultiply (block.context, member (getSlowPeriodMemberName()), allocator.createConstantInt64 (outputHalfWidth)));

            // A frame at the faster rate contributes to the slower side in proportion to its length
            AST::addAssignment (block, member (getInputScatterGainMemberName()),
                                AST::createDivide (block.context, allocator.createConstantFloat64 (static_cast<double> (innerRate)),
                                                   AST::createCast (allocator.float64Type, member (getSlowPeriodMemberName()))));

            AST::addAssignment (block, member (getOutputScatterGainMemberName()),
                                AST::createDivide (block.context, AST::createCast (allocator.float64Type, member (getOuterRateMemberName())),
                                                   AST::createCast (allocator.float64Type, member (getSlowPeriodMemberName()))));

            AST::addAssignment (block, member (getPhaseMemberName()), allocator.createConstantInt64 (innerRate));
        });

        auto& stateType = EventHandlerUtilities::getOrCreateStateStructType (processor);
        auto& ioType = EventHandlerUtilities::getOrCreateIoStructType (processor);

        for (auto name : { getOuterRateMemberName(), getPhaseMemberName(), getSlowPeriodMemberName(),
                           getInputReachMemberName(), getOutputReachMemberName() })
            stateType.addMember (name, allocator.int64Type);

        for (auto name : { getInputIndexMemberName(), getOutputIndexMemberName(),
                           getInputHistoryPositionMemberName(), getOutputHistoryPositionMemberName() })
            stateType.addMember (name, allocator.int32Type);

        stateType.addMember (getInputScatterGainMemberName(), allocator.float64Type);
        stateType.addMember (getOutputScatterGainMemberName(), allocator.float64Type);

        struct ResampledStream
        {
            const AST::EndpointDeclaration& endpoint;
            std::optional<int> arraySize;
            bool isSinc = false;

            // latched and linear streams
            ptr<const AST::TypeBase> bufferType;
            ptr<AST::Function> readFunction;

            // sinc streams
            ptr<const AST::TypeBase> historyType, accumulatorType;
            ptr<AST::Function> gatherFunction, scatterFunction, takeFunction;

            int getNumElements() const   { return arraySize ? *arraySize : 1; }

            std::string getMemberName (std::string_view suffix, int element) const
            {
                auto name = "_" + std::string (endpoint.getName()) + std::string (suffix);
                return arraySize ? name + "_" + std::to_string (element) : name;
            }

            std::string getBufferName (int element) const        { return getMemberName ("_buffer", element); }
            std::string getHistoryName (int element) const       { return getMemberName ("_history", element); }
            std::string getAccumulatorName (int element) const   { return getMemberName ("_accumulator", element); }

            AST::ValueBase& getElement (const AST::ObjectContext& context, AST::ValueBase& v, int element) const
            {
                if (! arraySize)
                    return v;

                return AST::createGetElement (context, v, element);
            }
        };

        std::vector<ResampledStream> streams;
        bool hasBufferedInputs = false, hasBufferedOutputs = false, hasSincInputs = false, hasSincOutputs = false;

        for (auto& endpoint : processor.endpoints.iterateAs<AST::EndpointDeclaration>())
        {
            if (endpoint.isStream())
            {
                auto& frameType = endpoint.getSingleDataType();
                auto isInput = static_cast<bool> (endpoint.isInput);
                auto name = std::string (endpoint.getName());

                auto mode = AST::InterpolationTypeEnum::Enum::latch;

                if (getFixedRateStrategyForEndpoint (endpointInterpolationStrategy, endpoint) != AST::InterpolationTypeEnum::Enum::latch
                     && frameType.isFloatOrVectorOfFloat())
                    mode = isInput ? inputMode : outputMode;

                ResampledStream stream { endpoint, endpoint.getArraySize() };

                if (mode == AST::InterpolationTypeEnum::Enum::sinc || mode == AST::InterpolationTypeEnum::Enum::best)
                {
                    auto halfWidth = FixedRateResampling::getKernelHalfWidth (mode);
                    stream.isSinc = true;
                    stream.historyType = createSincHistoryType (processor, frameType, halfWidth);
                    stream.accumulatorType = AST::createArrayOfType (processor, frameType, getSincAccumulatorSize (halfWidth));
                    stream.gatherFunction = createSincGatherFunction (processor, "_gather_" + name, frameType, *stream.historyType, mode);
                    stream.scatterFunction = createSincScatterFunction (processor, "_scatter_" + name, frameType, *stream.accumulatorType, mode);
                    stream.takeFunction = createAccumulatorTakeFunction (processor, "_take_" + name, frameType, *stream.accumulatorType,
                                                                         getSincAccumulatorSize (halfWidth));

                    for (int i = 0; i < stream.getNumElements(); ++i)
                    {
                        stateType.addMember (stream.getHistoryName (i), *stream.historyType);
                        stateType.addMember (stream.getAccumulatorName (i), *stream.accumulatorType);
                    }

                    (isInput ? hasSincInputs : hasSincOutputs) = true;
                }
                else
                {
                    auto bufferSize = isInput ? inputBufferSize : outputBufferSize;
                    stream.bufferType = AST::createArrayOfType (processor, frameType, bufferSize);
                    stream.readFunction = createHistoryReadFunction (processor, "_read_" + name, frameType, *stream.bufferType, bufferSize, mode);

                    for (int i = 0; i < stream.getNumElements(); ++i)
                        stateType.addMember (stream.getBufferName (i), *stream.bufferType);

                    (isInput ? hasBufferedInputs : hasBufferedOutputs) = true;
                }

                streams.push_back (std::move (stream));
            }
        }

        // reset() definition
        {
            auto& reset     = AST::createFunctionInModule (processor, allocator.voidType, processor.getStrings().resetFunctionName);
            auto stateParam = AST::addFunctionParameter (reset, stateType, "_state", true, false);
            auto& block     = *reset.getMainBlock();

            auto clear = [&] (const std::string& memberName, const AST::TypeBase& type)
            {
                auto& zero = block.context.allocate<AST::Cast>();
                zero.targetType.createReferenceTo (type);
                AST::addAssignment (block, AST::createGetStructMember (block.context, stateParam, memberName), zero);
            };

            for (auto& stream : streams)
            {
                for (int i = 0; i < stream.getNumElements(); ++i)
                {
                    if (stream.isSinc)
                    {
                        clear (stream.getHistoryName (i), *stream.historyType);
                        clear (stream.getAccumulatorName (i), *stream.accumulatorType);
                    }
                    else
                    {
                        clear (stream.getBufferName (i), *stream.bufferType);
                    }
                }
            }

            AST::addAssignment (block, AST::createGetStructMember (block.context, stateParam, getPhaseMemberName()),
                                allocator.createConstantInt64 (innerRate));

            if (auto fn = originalProcessor.findResetFunction())
                block.addStatement (AST::createFunctionCall (block.context, *fn,
                                                             AST::createGetStructMember (block.context, stateParam, "_state")));
        }

        // main() definition
        {
            auto& run       = AST::createFunctionInModule (processor, allocator.voidType, processor.getStrings().mainFunctionName);
            auto stateParam = AST::addFunctionParameter (run, stateType, "_state", true, false);
            auto ioParam    = AST::addFunctionParameter (run, ioType, "_io", true, false);
            auto& mainBlock = *run.getMainBlock();

            auto getMember = [&] (const AST::ScopeBlock& block, std::string_view name) -> AST::ValueBase&
            {
                return AST::createGetStructMember (block.context, stateParam, name);
            };

            auto negate = [&] (const AST::ScopeBlock& block, AST::ValueBase& v) -> AST::ValueBase&
            {
                return AST::createSubtract (block.context, allocator.createConstantInt64 (0), v);
            };

            // The sinc streams gather on the side running at the slower rate and scatter on the other
            auto addIfOuterIsSlower = [&] (AST::ScopeBlock& block, AST::ScopeBlock& outerIsSlower, AST::ScopeBlock& outerIsFaster)
            {
                block.addStatement (AST::createIfStatement (block.context,
                                                            AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::lessThan,
                                                                                 getMember (block, getOuterRateMemberName()),
                                                                                 allocator.createConstantInt64 (innerRate)),
                                                            outerIsSlower, outerIsFaster));
            };

            auto advanceIndex = [&] (AST::ScopeBlock& block, std::string_view name, int bufferSize)
            {
                AST::addAssignment (block, getMember (block, name),
                                    AST::createAdd (block.context, getMember (block, name), allocator.createConstantInt32 (1)));

                block.addStatement (AST::createIfStatement (block.context,
                                                            AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::equals,
                                                                                 getMember (block, name), allocator.createConstantInt32 (bufferSize)),
                                                            AST::createAssignment (block.context, getMember (block, name),
                                                                                   allocator.createConstantInt32 (0))));
            };

            auto writeToBuffers = [&] (AST::ScopeBlock& block, bool inputs,
                                       const std::function<AST::ValueBase&(const ResampledStream&, int)>& getSource)
            {
                for (auto& stream : streams)
                    if (static_cast<bool> (stream.endpoint.isInput) == inputs && ! stream.isSinc)
                        for (int i = 0; i < stream.getNumElements(); ++i)
                            AST::addAssignment (block,
                                                AST::createGetElement (block.context, getMember (block, stream.getBufferName (i)),
                                                                       getMember (block, inputs ? getInputIndexMemberName() : getOutputIndexMemberName())),
                                                getSource (stream, i));
            };

            auto readFromBuffers = [&] (AST::ScopeBlock& block, bool inputs, const AST::VariableDeclaration& distance,
                                        const std::function<AST::ValueBase&(const ResampledStream&)>& getTarget)
            {
                for (auto& stream : streams)
                {
                    if (static_cast<bool> (stream.endpoint.isInput) == inputs && ! stream.isSinc)
                    {
                        for (int i = 0; i < stream.getNumElements(); ++i)
                        {
                            auto& spacing = inputs ? static_cast<AST::ValueBase&> (allocator.createConstantInt64 (innerRate))
                                                   : getMember (block, getOuterRateMemberName());

                            AST::addAssignment (block, stream.getElement (block.context, getTarget (stream), i),
                                                AST::createFunctionCall (block.context, *stream.readFunction,
                                                                         getMember (block, stream.getBufferName (i)),
                                                                         getMember (block, inputs ? getInputIndexMemberName() : getOutputIndexMemberName()),
                                                                         AST::createVariableReference (block.context, distance),
                                                                         spacing,
                                                                         getMember (block, getSlowPeriodMemberName())));
                        }
                    }
                }
            };

            // Adds the newest frame to each history, which is stored twice so that the frames
            // from the newest one onwards are always contiguous
            auto pushToHistories = [&] (AST::ScopeBlock& block, bool inputs,
                                        const std::function<AST::ValueBase&(const ResampledStream&, int)>& getSource)
            {
                auto historySize = getSincHistorySize (inputs ? inputHalfWidth : outputHalfWidth);
                auto positionName = inputs ? getInputHistoryPositionMemberName() : getOutputHistoryPositionMemberName();

                block.addStatement (AST::createIfStatement (block.context,
                                                            AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::equals,
                                                                                 getMember (block, positionName), allocator.createConstantInt32 (0)),
                                                            AST::createAssignment (block.context, getMember (block, positionName),
                                                                                   allocator.createConstantInt32 (historySize))));

                AST::addAssignment (block, getMember (block, positionName),
                                    AST::createSubtract (block.context, getMember (block, positionName), allocator.createConstantInt32 (1)));

                for (auto& stream : streams)
                {
                    if (static_cast<bool> (stream.endpoint.isInput) == inputs && stream.isSinc)
                    {
                        for (int i = 0; i < stream.getNumElements(); ++i)
                        {
                            for (int copy = 0; copy < 2; ++copy)
                            {
                                auto getPosition = [&]() -> AST::ValueBase&
                                {
                                    return AST::createAdd (block.context, getMember (block, positionName),
                                                           allocator.createConstantInt32 (copy * historySize));
                                };

                                if (! hasAlignedSincHistory (stream.endpoint.getSingleDataType()))
                                {
                                    AST::addAssignment (block, AST::createGetElement (block.context, getMember (block, stream.getHistoryName (i)), getPosition()),
                                                        getSource (stream, i));
                                    continue;
                                }

                                // A scalar stream's history is held at four alignments, as vectors (see createSincHistoryType())
                                for (int alignment = 0; alignment < 4; ++alignment)
                                {
                                    auto getFlatIndex = [&]() -> AST::ValueBase&
                                    {
                                        return AST::createAdd (block.context, getPosition(), allocator.createConstantInt32 (4 - alignment));
                                    };

                                    auto& vectorIndex = AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::rightShift,
                                                                             getFlatIndex(), allocator.createConstantInt32 (2));
                                    auto& lane = AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::bitwiseAnd,
                                                                      getFlatIndex(), allocator.createConstantInt32 (3));

                                    AST::addAssignment (block,
                                                        AST::createGetElement (block.context,
                                                                               AST::createGetElement (block.context,
                                                                                                      AST::createGetElement (block.context, getMember (block, stream.getHistoryName (i)), alignment),
                                                                                                      vectorIndex),
                                                                               lane),
                                                        getSource (stream, i));
                                }
                            }
                        }
                    }
                }
            };

            auto gatherFromHistories = [&] (AST::ScopeBlock& block, bool inputs,
                                            const std::function<AST::ValueBase&()>& getDistance,
                                            const std::function<AST::ValueBase&(const ResampledStream&)>& getTarget)
            {
                auto positionName = inputs ? getInputHistoryPositionMemberName() : getOutputHistoryPositionMemberName();

                for (auto& stream : streams)
                    if (static_cast<bool> (stream.endpoint.isInput) == inputs && stream.isSinc)
                        for (int i = 0; i < stream.getNumElements(); ++i)
                            AST::addAssignment (block, stream.getElement (block.context, getTarget (stream), i),
                                                AST::createFunctionCall (block.context, *stream.gatherFunction,
                                                                         getMember (block, stream.getHistoryName (i)),
                                                                         getMember (block, positionName),
                                                                         getDistance(),
                                                                         getMember (block, getSlowPeriodMemberName())));
            };

            auto scatterToAccumulators = [&] (AST::ScopeBlock& block, bool inputs,
                                              const std::function<AST::ValueBase&()>& getDistance,
                                              const std::function<AST::ValueBase&(const ResampledStream&, int)>& getSource)
            {
                for (auto& stream : streams)
                    if (static_cast<bool> (stream.endpoint.isInput) == inputs && stream.isSinc)
                        for (int i = 0; i < stream.getNumElements(); ++i)
                            block.addStatement (AST::createFunctionCall (block.context, *stream.scatterFunction,
                                                                         getMember (block, stream.getAccumulatorName (i)),
                                                                         getSource (stream, i),
                                                                         getDistance(),
                                                                         getMember (block, getSlowPeriodMemberName()),
                                                                         getMember (block, inputs ? getInputScatterGainMemberName()
                                                                                                  : getOutputScatterGainMemberName())));
            };

            auto takeFromAccumulators = [&] (AST::ScopeBlock& block, bool inputs,
                                             const std::function<AST::ValueBase&(const ResampledStream&)>& getTarget)
            {
                for (auto& stream : streams)
                    if (static_cast<bool> (stream.endpoint.isInput) == inputs && stream.isSinc)
                        for (int i = 0; i < stream.getNumElements(); ++i)
                            AST::addAssignment (block, stream.getElement (block.context, getTarget (stream), i),
                                                AST::createFunctionCall (block.context, *stream.takeFunction,
                                                                         getMember (block, stream.getAccumulatorName (i))));
            };

            copyInputValuesToWrappedState (processor, mainBlock, stateParam);

            auto& resampleBlock = run.allocateChild<AST::ScopeBlock>();

            auto getIOStream = [&] (const AST::ScopeBlock& block, const ResampledStream& stream) -> AST::ValueBase&
            {
                return AST::createGetStructMember (block.context, ioParam, stream.endpoint.getName());
            };

            if (hasBufferedInputs)
                advanceIndex (resampleBlock, getInputIndexMemberName(), inputBufferSize);

            writeToBuffers (resampleBlock, true, [&] (const ResampledStream& stream, int i) -> AST::ValueBase&
            {
                return stream.getElement (resampleBlock.context, getIOStream (resampleBlock, stream), i);
            });

            AST::addAssignment (resampleBlock, getMember (resampleBlock, getPhaseMemberName()),
                                AST::createSubtract (resampleBlock.context, getMember (resampleBlock, getPhaseMemberName()), allocator.createConstantInt64 (innerRate)));

            if (hasSincInputs)
            {
                auto& pushBlock = run.allocateChild<AST::ScopeBlock>();
                auto& scatterBlock = run.allocateChild<AST::ScopeBlock>();

                pushToHistories (pushBlock, true, [&] (const ResampledStream& stream, int i) -> AST::ValueBase&
                {
                    return stream.getElement (pushBlock.context, getIOStream (pushBlock, stream), i);
                });

                // The input frame reaches the inner frames from the next one onwards, at a distance
                // measured from the next one
                scatterToAccumulators (scatterBlock, true,
                                       [&]() -> AST::ValueBase& { return getMember (scatterBlock, getPhaseMemberName()); },
                                       [&] (const ResampledStream& stream, int i) -> AST::ValueBase&
                                       {
                                           return stream.getElement (scatterBlock.context, getIOStream (scatterBlock, stream), i);
                                       });

                addIfOuterIsSlower (resampleBlock, pushBlock, scatterBlock);
            }

            if (auto wrappedMainFunction = originalProcessor.findMainFunction())
            {
                auto& loopBlock = run.allocateChild<AST::ScopeBlock>();

                auto& inputDistance = AST::createLocalVariable (loopBlock, "inputDistance", allocator.int64Type,
                                                                AST::createSubtract (loopBlock.context,
                                                                                     getMember (loopBlock, getInputReachMemberName()),
                                                                                     getMember (loopBlock, getPhaseMemberName())));

                auto& wrappedIO = AST::createLocalVariable (loopBlock, "wrappedIO", EventHandlerUtilities::getOrCreateIoStructType (originalProcessor), {});

                auto getWrappedStream = [&] (const AST::ScopeBlock& block, const ResampledStream& stream) -> AST::ValueBase&
                {
                    return AST::createGetStructMember (block.context, AST::createVariableReference (block.context, wrappedIO), stream.endpoint.getName());
                };

                readFromBuffers (loopBlock, true, inputDistance, [&] (const ResampledStream& stream) -> AST::ValueBase&
                {
                    return getWrappedStream (loopBlock, stream);
                });

                if (hasSincInputs)
                {
                    auto& gatherBlock = run.allocateChild<AST::ScopeBlock>();
                    auto& takeBlock = run.allocateChild<AST::ScopeBlock>();

                    gatherFromHistories (gatherBlock, true,
                                         [&]() -> AST::ValueBase& { return getMember (gatherBlock, getPhaseMemberName()); },
                                         [&] (const ResampledStream& stream) -> AST::ValueBase& { return getWrappedStream (gatherBlock, stream); });

                    takeFromAccumulators (takeBlock, true, [&] (const ResampledStream& stream) -> AST::ValueBase&
                    {
                        return getWrappedStream (takeBlock, stream);
                    });

                    addIfOuterIsSlower (loopBlock, gatherBlock, takeBlock);
                }

                loopBlock.addStatement (AST::createFunctionCall (loopBlock.context, *wrappedMainFunction,
                                                                 getMember (loopBlock, "_state"),
                                                                 AST::createVariableReference (loopBlock.context, wrappedIO)));

                if (hasBufferedOutputs)
                    advanceIndex (loopBlock, getOutputIndexMemberName(), outputBufferSize);

                writeToBuffers (loopBlock, false, [&] (const ResampledStream& stream, int i) -> AST::ValueBase&
                {
                    return stream.getElement (loopBlock.context, getWrappedStream (loopBlock, stream), i);
                });

                if (hasSincOutputs)
                {
                    auto& scatterBlock = run.allocateChild<AST::ScopeBlock>();
                    auto& pushBlock = run.allocateChild<AST::ScopeBlock>();

                    // The inner frame reaches the outer frames from the current one onwards, and the
                    // distance is measured back from the current one to one inner frame after it
                    scatterToAccumulators (scatterBlock, false,
                                           [&]() -> AST::ValueBase&
                                           {
                                               return negate (scatterBlock, AST::createAdd (scatterBlock.context,
                                                                                            getMember (scatterBlock, getOuterRateMemberName()),
                                                                                            getMember (scatterBlock, getPhaseMemberName())));
                                           },
                                           [&] (const ResampledStream& stream, int i) -> AST::ValueBase&
                                           {
                                               return stream.getElement (scatterBlock.context, getWrappedStream (scatterBlock, stream), i);
                                           });

                    pushToHistories (pushBlock, false, [&] (const ResampledStream& stream, int i) -> AST::ValueBase&
                    {
                        return stream.getElement (pushBlock.context, getWrappedStream (pushBlock, stream), i);
                    });

                    addIfOuterIsSlower (loopBlock, scatterBlock, pushBlock);
                }

                AST::addAssignment (loopBlock, getMember (loopBlock, getPhaseMemberName()),
                                    AST::createAdd (loopBlock.context, getMember (loopBlock, getPhaseMemberName()),
                                                    getMember (loopBlock, getOuterRateMemberName())));

                auto& loop = resampleBlock.allocateChild<AST::LoopStatement>();
                loop.condition.referTo (AST::createBinaryOp (resampleBlock.context, AST::BinaryOpTypeEnum::Enum::lessThanOrEqual,
                                                             getMember (resampleBlock, getPhaseMemberName()), allocator.createConstantInt64 (0)));
                loop.body.referTo (loopBlock);
                resampleBlock.addStatement (loop);
            }

            if (hasBufferedOutputs)
            {
                auto& outputDistance = AST::createLocalVariable (resampleBlock, "outputDistance", allocator.int64Type,
                                                                 AST::createAdd (resampleBlock.context,
                                                                                 getMember (resampleBlock, getPhaseMemberName()),
                                                                                 getMember (resampleBlock, getOutputReachMemberName())));

                readFromBuffers (resampleBlock, false, outputDistance, [&] (const ResampledStream& stream) -> AST::ValueBase&
                {
                    return getIOStream (resampleBlock, stream);
                });
            }

            if (hasSincOutputs)
            {
                auto& takeBlock = run.allocateChild<AST::ScopeBlock>();
                auto& gatherBlock = run.allocateChild<AST::ScopeBlock>();

                takeFromAccumulators (takeBlock, false, [&] (const ResampledStream& stream) -> AST::ValueBase&
                {
                    return getIOStream (takeBlock, stream);
                });

                // The newest inner frame is the one before the next, which is phase units ahead
                gatherFromHistories (gatherBlock, false,
                                     [&]() -> AST::ValueBase& { return negate (gatherBlock, getMember (gatherBlock, getPhaseMemberName())); },
                                     [&] (const ResampledStream& stream) -> AST::ValueBase& { return getIOStream (gatherBlock, stream); });

                addIfOuterIsSlower (resampleBlock, takeBlock, gatherBlock);
            }

            // When the parent turns out to be running at the node's frequency, the node's streams are passed straight through
            if (auto wrappedMainFunction = originalProcessor.findMainFunction())
            {
                auto& bypassBlock = run.allocateChild<AST::ScopeBlock>();
                auto& wrappedIO = AST::createLocalVariable (bypassBlock, "wrappedIO", EventHandlerUtilities::getOrCreateIoStructType (originalProcessor), {});

                auto copyStreams = [&] (bool inputs)
                {
                    for (auto& stream : streams)
                    {
                        if (static_cast<bool> (stream.endpoint.isInput) == inputs)
                        {
                            auto& wrappedMember = AST::createGetStructMember (bypassBlock.context, AST::createVariableReference (bypassBlock.context, wrappedIO),
                                                                              stream.endpoint.getName());
                            auto& ioMember = getIOStream (bypassBlock, stream);

                            if (inputs)
                                AST::addAssignment (bypassBlock, wrappedMember, ioMember);
                            else
                                AST::addAssignment (bypassBlock, ioMember, wrappedMember);
                        }
                    }
                };

                copyStreams (true);

                bypassBlock.addStatement (AST::createFunctionCall (bypassBlock.context, *wrappedMainFunction,
                                                                   getMember (bypassBlock, "_state"),
                                                                   AST::createVariableReference (bypassBlock.context, wrappedIO)));
                copyStreams (false);

                mainBlock.addStatement (AST::createIfStatement (mainBlock.context,
                                                                AST::createBinaryOp (mainBlock.context, AST::BinaryOpTypeEnum::Enum::equals,
                                                                                     getMember (mainBlock, getOuterRateMemberName()),
                                                                                     allocator.createConstantInt64 (innerRate)),
                                                                bypassBlock, resampleBlock));
            }
            else
            {
                mainBlock.addStatement (resampleBlock);
            }

            copyOutputValuesFromWrappedState (processor, mainBlock, stateParam);
        }

        return processor;
    }

    /// A sinc stream's history holds the frames that a kernel can reach, from the newest one
    static int getSincHistorySize (int halfWidth)       { return 2 * halfWidth + 2; }

    static bool hasAlignedSincHistory (const AST::TypeBase& frameType)    { return frameType.getAsPrimitiveType() != nullptr; }

    /// The history is a ring buffer stored twice, so that the frames from the newest one onwards are
    /// contiguous. A scalar stream holds it at each of four alignments, as vectors, so that any four
    /// consecutive frames can be read as one vector: vector j of alignment a holds frames 4j + a - 4 onwards.
    static const AST::TypeBase& createSincHistoryType (AST::ProcessorBase& processor, const AST::TypeBase& frameType, int halfWidth)
    {
        auto numFrames = 2 * getSincHistorySize (halfWidth);

        if (! hasAlignedSincHistory (frameType))
            return AST::createArrayOfType (processor, frameType, numFrames);

        auto& vectorType = processor.context.allocator.createVectorType (*frameType.getAsPrimitiveType(), 4);
        auto& alignmentType = AST::createArrayOfType (processor, vectorType, (numFrames + 4 + 3) / 4);
        return AST::createArrayOfType (processor, alignmentType, 4);
    }

    /// A sinc stream's accumulators hold the frames that a kernel can reach, from the next one
    static int getSincAccumulatorSize (int halfWidth)   { return 2 * halfWidth + 1; }

    /// Creates a function which reads a value from a buffer of the most recent frames of a stream, at a
    /// given distance back from the newest one, either latching or interpolating linearly. The distance
    /// and the time between frames are in the units used by buildFixedRateTransform().
    static AST::Function& createHistoryReadFunction (AST::ProcessorBase& processor, const std::string& name,
                                                     const AST::TypeBase& frameType, const AST::TypeBase& bufferType,
                                                     int bufferSize, AST::InterpolationTypeEnum::Enum mode)
    {
        auto& allocator  = processor.context.allocator;
        auto& fn         = AST::createFunctionInModule (processor, frameType, processor.getStringPool().get (name));
        auto buffer      = AST::addFunctionParameter (fn, bufferType, "buffer", true, true);
        auto newest      = AST::addFunctionParameter (fn, allocator.int32Type, "newest");
        auto distance    = AST::addFunctionParameter (fn, allocator.int64Type, "distance");
        auto spacing     = AST::addFunctionParameter (fn, allocator.int64Type, "spacing");
        AST::addFunctionParameter (fn, allocator.int64Type, "slowPeriod");
        auto& block      = *fn.getMainBlock();

        auto& elementType = frameType.getAsVectorType() != nullptr ? frameType.getAsVectorType()->getElementType() : frameType;

        auto ref = [] (const AST::ScopeBlock& b, const AST::VariableDeclaration& v) -> AST::ValueBase&
        {
            return AST::createVariableReference (b.context, v);
        };

        auto toFloat64 = [&] (AST::ValueBase& v) -> AST::ValueBase&   { return AST::createCast (allocator.float64Type, v); };

        // index = newest - frame, wrapped into the buffer
        auto createIndex = [&] (AST::ScopeBlock& b, std::string_view indexName, AST::ValueBase& frame) -> AST::VariableDeclaration&
        {
            auto& index = AST::createLocalVariable (b, indexName, allocator.int32Type,
                                                    AST::createSubtract (b.context, newest, AST::createCast (allocator.int32Type, frame)));

            b.addStatement (AST::createIfStatement (b.context,
                                                    AST::createBinaryOp (b.context, AST::BinaryOpTypeEnum::Enum::lessThan,
                                                                         ref (b, index), allocator.createConstantInt32 (0)),
                                                    AST::createAssignment (b.context, ref (b, index),
                                                                           AST::createAdd (b.context, ref (b, index),
                                                                                           allocator.createConstantInt32 (bufferSize)))));
            return index;
        };

        auto readBuffer = [&] (const AST::ScopeBlock& b, const AST::VariableDeclaration& index) -> AST::ValueBase&
        {
            return AST::createGetElement (b.context, static_cast<AST::VariableReference&> (buffer), ref (b, index));
        };

        if (mode == AST::InterpolationTypeEnum::Enum::linear)
        {
            auto& frame = AST::createLocalVariable (block, "frame", allocator.int64Type, AST::createDivide (block.context, distance, spacing));

            auto& fraction = AST::createLocalVariable (block, "fraction", allocator.float64Type,
                                                       AST::createDivide (block.context,
                                                                          toFloat64 (AST::createSubtract (block.context, distance,
                                                                                                          AST::createMultiply (block.context, ref (block, frame), spacing))),
                                                                          toFloat64 (spacing)));

            auto& index1 = createIndex (block, "index1", ref (block, frame));
            auto& index2 = createIndex (block, "index2", AST::createAdd (block.context, ref (block, frame), allocator.createConstantInt64 (1)));
            auto& newer = AST::createLocalVariable (block, "newer", frameType, readBuffer (block, index1));

            AST::addReturnStatement (block, AST::createAdd (block.context, ref (block, newer),
                                                            AST::createMultiply (block.context,
                                                                                 AST::createSubtract (block.context, readBuffer (block, index2), ref (block, newer)),
                                                                                 AST::createCast (elementType, ref (block, fraction)))));
            return fn;
        }

        // latch: the most recent frame at or before the time being read
        auto& frame = AST::createLocalVariable (block, "frame", allocator.int64Type,
                                                AST::createDivide (block.context,
                                                                   AST::createAdd (block.context, distance,
                                                                                   AST::createSubtract (block.context, spacing, allocator.createConstantInt64 (1))),
                                                                   spacing));
        auto& index = createIndex (block, "index", ref (block, frame));
        AST::addReturnStatement (block, readBuffer (block, index));
        return fn;
    }

    /// The parts of a sinc read or write which depend on the distance between the frames involved.
    /// For a distance (in slow frames) of v / P = c + phi, where 0 < phi <= 1, the kernel is applied
    /// at -halfWidth + phi + k for k = 0 .. 2 * halfWidth - 1, to frames which start at -c.
    struct SincKernelPosition
    {
        SincKernelPosition (AST::ScopeBlock& block, AST::Allocator& allocator,
                            AST::ValueBase& distance, AST::ValueBase& period, const AST::TypeBase& elementType,
                            AST::VariableDeclaration& table, AST::InterpolationTypeEnum::Enum mode, int maxFirstFrame)
            : taps (2 * FixedRateResampling::getKernelHalfWidth (mode)), kernelTable (table), weightType (elementType), alloc (allocator)
        {
            auto pointsPerSample = FixedRateResampling::kernelTablePointsPerSample;
            auto& v = AST::createLocalVariable (block, "v", allocator.int64Type, distance);
            auto& p = AST::createLocalVariable (block, "period", allocator.int64Type, period);
            auto& q = AST::createLocalVariable (block, "q", allocator.int64Type, AST::createDivide (block.context, ref (block, v), ref (block, p)));

            // c = ceil (v / p) - 1
            auto& c = AST::createLocalVariable (block, "c", allocator.int64Type,
                                                AST::createSubtract (block.context, ref (block, q), allocator.createConstantInt64 (1)));

            block.addStatement (AST::createIfStatement (block.context,
                                                        AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::greaterThan,
                                                                             AST::createSubtract (block.context, ref (block, v),
                                                                                                  AST::createMultiply (block.context, ref (block, q), ref (block, p))),
                                                                             allocator.createConstantInt64 (0)),
                                                        AST::createAssignment (block.context, ref (block, c), ref (block, q))));

            auto& position = AST::createLocalVariable (block, "position", allocator.float64Type,
                                                       AST::createMultiply (block.context,
                                                                            AST::createCast (allocator.float64Type,
                                                                                             AST::createSubtract (block.context, ref (block, v),
                                                                                                                  AST::createMultiply (block.context, ref (block, c), ref (block, p)))),
                                                                            AST::createDivide (block.context,
                                                                                               allocator.createConstantFloat64 (static_cast<double> (pointsPerSample)),
                                                                                               AST::createCast (allocator.float64Type, ref (block, p)))));

            auto& row = AST::createLocalVariable (block, "row", allocator.int32Type, AST::createCast (allocator.int32Type, ref (block, position)));
            clamp (block, row, 0, pointsPerSample - 1);

            fraction = AST::createLocalVariable (block, "fraction", elementType,
                                                 AST::createCast (elementType,
                                                                  AST::createSubtract (block.context, ref (block, position),
                                                                                       AST::createCast (allocator.float64Type, ref (block, row)))));

            rowStart = AST::createLocalVariable (block, "rowStart", allocator.int32Type,
                                                 AST::createMultiply (block.context, ref (block, row), allocator.createConstantInt32 (taps)));

            firstFrame = AST::createLocalVariable (block, "firstFrame", allocator.int32Type,
                                                   AST::createCast (allocator.int32Type,
                                                                    AST::createSubtract (block.context, allocator.createConstantInt64 (0), ref (block, c))));
            clamp (block, *firstFrame, 0, maxFirstFrame);
        }

        /// The weight for tap rowStart + tap, interpolated between this row and the next
        AST::ValueBase& createWeight (const AST::ScopeBlock& block, const AST::VariableDeclaration& tap)
        {
            auto readTable = [&] (int offset) -> AST::ValueBase&
            {
                return AST::createCast (weightType,
                                        AST::createGetElement (block.context, AST::createVariableReference (block.context, kernelTable),
                                                               AST::createAdd (block.context,
                                                                               AST::createAdd (block.context, ref (block, *rowStart), ref (block, tap)),
                                                                               alloc.createConstantInt32 (offset))));
            };

            return AST::createAdd (block.context, readTable (0),
                                   AST::createMultiply (block.context,
                                                        AST::createSubtract (block.context, readTable (taps), readTable (0)),
                                                        ref (block, *fraction)));
        }

        /// The weights for taps 4 * group to 4 * group + 3, as a vector of the given type, from
        /// a table of vectors (see getOrCreateKernelTable())
        AST::ValueBase& createWeights (const AST::ScopeBlock& block, const AST::VariableDeclaration& group, const AST::TypeBase& vectorType,
                                       const AST::VariableDeclaration& vectorTable)
        {
            auto readTable = [&] (int offset) -> AST::ValueBase&
            {
                auto& index = AST::createAdd (block.context,
                                              AST::createAdd (block.context,
                                                              AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::rightShift,
                                                                                   ref (block, *rowStart), alloc.createConstantInt32 (2)),
                                                              ref (block, group)),
                                              alloc.createConstantInt32 (offset / 4));

                return AST::createCast (vectorType, AST::createGetElement (block.context, AST::createVariableReference (block.context, vectorTable), index));
            };

            return AST::createAdd (block.context, readTable (0),
                                   AST::createMultiply (block.context,
                                                        AST::createSubtract (block.context, readTable (taps), readTable (0)),
                                                        ref (block, *fraction)));
        }

        static AST::ValueBase& ref (const AST::ScopeBlock& b, const AST::VariableDeclaration& v)
        {
            return AST::createVariableReference (b.context, v);
        }

        void clamp (AST::ScopeBlock& block, AST::VariableDeclaration& v, int32_t minValue, int32_t maxValue)
        {
            block.addStatement (AST::createIfStatement (block.context,
                                                        AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::lessThan,
                                                                             ref (block, v), alloc.createConstantInt32 (minValue)),
                                                        AST::createAssignment (block.context, ref (block, v), alloc.createConstantInt32 (minValue))));

            block.addStatement (AST::createIfStatement (block.context,
                                                        AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::greaterThan,
                                                                             ref (block, v), alloc.createConstantInt32 (maxValue)),
                                                        AST::createAssignment (block.context, ref (block, v), alloc.createConstantInt32 (maxValue))));
        }

        int taps;
        AST::VariableDeclaration& kernelTable;
        const AST::TypeBase& weightType;
        AST::Allocator& alloc;
        ptr<AST::VariableDeclaration> fraction, rowStart, firstFrame;
    };

    /// Adds a loop over k from 0 to end in steps of the given size
    static void addCountingLoop (AST::Function& fn, AST::ScopeBlock& block, std::string_view counterName, int end, int step,
                                 const std::function<void(AST::ScopeBlock&, const AST::VariableDeclaration&)>& createBody)
    {
        auto& allocator = fn.context.allocator;
        auto& counter = AST::createLocalVariable (block, counterName, allocator.int32Type, allocator.createConstantInt32 (0));
        auto& body = fn.allocateChild<AST::ScopeBlock>();

        createBody (body, counter);

        AST::addAssignment (body, AST::createVariableReference (body.context, counter),
                            AST::createAdd (body.context, AST::createVariableReference (body.context, counter), allocator.createConstantInt32 (step)));

        auto& loop = block.allocateChild<AST::LoopStatement>();
        loop.condition.referTo (AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::lessThan,
                                                     AST::createVariableReference (block.context, counter), allocator.createConstantInt32 (end)));
        loop.body.referTo (body);
        block.addStatement (loop);
    }

    static const AST::TypeBase& getElementType (const AST::TypeBase& frameType)
    {
        return frameType.getAsVectorType() != nullptr ? frameType.getAsVectorType()->getElementType() : frameType;
    }

    /// Creates a function which applies the kernel to a stream's history (as written by
    /// buildFixedRateTransform(), with the newest frame at index "newest"), at a distance of
    /// distance / period frames back from the newest one
    static AST::Function& createSincGatherFunction (AST::ProcessorBase& processor, const std::string& name,
                                                    const AST::TypeBase& frameType, const AST::TypeBase& historyType,
                                                    AST::InterpolationTypeEnum::Enum mode)
    {
        auto& allocator  = processor.context.allocator;
        auto& fn         = AST::createFunctionInModule (processor, frameType, processor.getStringPool().get (name));
        auto history     = AST::addFunctionParameter (fn, historyType, "history", true, true);
        auto newest      = AST::addFunctionParameter (fn, allocator.int32Type, "newest");
        auto distance    = AST::addFunctionParameter (fn, allocator.int64Type, "distance");
        auto period      = AST::addFunctionParameter (fn, allocator.int64Type, "period");
        auto& block      = *fn.getMainBlock();

        // the history holds every frame that the kernel can reach, so firstFrame + taps <= historySize
        SincKernelPosition kernel (block, allocator, distance, period, getElementType (frameType),
                                   getOrCreateKernelTable (processor.getRootNamespace(), mode, false), mode, 2);

        auto& start = AST::createLocalVariable (block, "start", allocator.int32Type,
                                                AST::createAdd (block.context, newest, SincKernelPosition::ref (block, *kernel.firstFrame)));

        if (hasAlignedSincHistory (frameType))
        {
            auto& vectorType = allocator.createVectorType (*frameType.getAsPrimitiveType(), 4);
            auto& vectorTable = getOrCreateKernelTable (processor.getRootNamespace(), mode, true);

            // the alignment at which the frames from start onwards begin a vector
            auto& alignment = AST::createLocalVariable (block, "alignment", allocator.int32Type,
                                                        AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::bitwiseAnd,
                                                                             SincKernelPosition::ref (block, start), allocator.createConstantInt32 (3)));

            auto& firstVector = AST::createLocalVariable (block, "firstVector", allocator.int32Type,
                                                          AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::rightShift,
                                                                               AST::createSubtract (block.context,
                                                                                                    AST::createAdd (block.context, SincKernelPosition::ref (block, start),
                                                                                                                    allocator.createConstantInt32 (4)),
                                                                                                    SincKernelPosition::ref (block, alignment)),
                                                                               allocator.createConstantInt32 (2)));

            auto& sum = AST::createLocalVariable (block, "sum", vectorType, {});

            addCountingLoop (fn, block, "group", kernel.taps / 4, 1, [&] (AST::ScopeBlock& body, const AST::VariableDeclaration& group)
            {
                auto& frames = AST::createGetElement (body.context,
                                                      AST::createGetElement (body.context, static_cast<AST::VariableReference&> (history),
                                                                             SincKernelPosition::ref (body, alignment)),
                                                      AST::createAdd (body.context, SincKernelPosition::ref (body, firstVector),
                                                                      SincKernelPosition::ref (body, group)));

                AST::addAssignment (body, SincKernelPosition::ref (body, sum),
                                    AST::createAdd (body.context, SincKernelPosition::ref (body, sum),
                                                    AST::createMultiply (body.context, frames,
                                                                         kernel.createWeights (body, group, vectorType, vectorTable))));
            });

            auto element = [&] (int i) -> AST::ValueBase&   { return AST::createGetElement (block.context, SincKernelPosition::ref (block, sum), i); };

            AST::addReturnStatement (block, AST::createAdd (block.context,
                                                            AST::createAdd (block.context, element (0), element (1)),
                                                            AST::createAdd (block.context, element (2), element (3))));
            return fn;
        }

        // Four sums, to shorten the chain of additions
        std::vector<ptr<AST::VariableDeclaration>> sums;

        for (int i = 0; i < 4; ++i)
            sums.push_back (AST::createLocalVariable (block, "sum" + std::to_string (i), frameType, {}));

        addCountingLoop (fn, block, "k", kernel.taps, 4, [&] (AST::ScopeBlock& body, const AST::VariableDeclaration& k)
        {
            for (int i = 0; i < 4; ++i)
            {
                auto& tap = AST::createLocalVariable (body, "tap" + std::to_string (i), allocator.int32Type,
                                                      AST::createAdd (body.context, SincKernelPosition::ref (body, k), allocator.createConstantInt32 (i)));
                auto& frameIndex = AST::createAdd (body.context, SincKernelPosition::ref (body, start), SincKernelPosition::ref (body, tap));

                AST::addAssignment (body, SincKernelPosition::ref (body, *sums[(size_t) i]),
                                    AST::createAdd (body.context, SincKernelPosition::ref (body, *sums[(size_t) i]),
                                                    AST::createMultiply (body.context,
                                                                         AST::createGetElement (body.context, static_cast<AST::VariableReference&> (history), frameIndex),
                                                                         kernel.createWeight (body, tap))));
            }
        });

        AST::addReturnStatement (block, AST::createAdd (block.context,
                                                        AST::createAdd (block.context, SincKernelPosition::ref (block, *sums[0]), SincKernelPosition::ref (block, *sums[1])),
                                                        AST::createAdd (block.context, SincKernelPosition::ref (block, *sums[2]), SincKernelPosition::ref (block, *sums[3]))));
        return fn;
    }

    /// Creates a function which adds a frame, scaled by gain, to the accumulators that the kernel
    /// reaches, where the first accumulator is distance / period frames after the frame
    static AST::Function& createSincScatterFunction (AST::ProcessorBase& processor, const std::string& name,
                                                     const AST::TypeBase& frameType, const AST::TypeBase& accumulatorType,
                                                     AST::InterpolationTypeEnum::Enum mode)
    {
        auto& allocator    = processor.context.allocator;
        auto& fn           = AST::createFunctionInModule (processor, allocator.voidType, processor.getStringPool().get (name));
        auto accumulators  = AST::addFunctionParameter (fn, accumulatorType, "accumulators", true, false);
        auto value         = AST::addFunctionParameter (fn, frameType, "value");
        auto distance      = AST::addFunctionParameter (fn, allocator.int64Type, "distance");
        auto period        = AST::addFunctionParameter (fn, allocator.int64Type, "period");
        auto gain          = AST::addFunctionParameter (fn, allocator.float64Type, "gain");
        auto& block        = *fn.getMainBlock();
        auto& elementType  = getElementType (frameType);

        // the accumulators cover every frame that the kernel can reach, so firstFrame + taps <= accumulatorSize
        SincKernelPosition kernel (block, allocator, distance, period, elementType,
                                   getOrCreateKernelTable (processor.getRootNamespace(), mode, false), mode, 1);

        auto& scaled = AST::createLocalVariable (block, "scaled", frameType,
                                                 AST::createMultiply (block.context, value, AST::createCast (elementType, gain)));

        addCountingLoop (fn, block, "k", kernel.taps, 1, [&] (AST::ScopeBlock& body, const AST::VariableDeclaration& k)
        {
            auto getIndex = [&]() -> AST::ValueBase&
            {
                return AST::createAdd (body.context, SincKernelPosition::ref (body, *kernel.firstFrame), SincKernelPosition::ref (body, k));
            };

            AST::addAssignment (body, AST::createGetElement (body.context, static_cast<AST::VariableReference&> (accumulators), getIndex()),
                                AST::createAdd (body.context,
                                                AST::createGetElement (body.context, static_cast<AST::VariableReference&> (accumulators), getIndex()),
                                                AST::createMultiply (body.context, SincKernelPosition::ref (body, scaled),
                                                                     kernel.createWeight (body, k))));
        });

        return fn;
    }

    /// Creates a function which returns the first accumulator, and moves the others along
    static AST::Function& createAccumulatorTakeFunction (AST::ProcessorBase& processor, const std::string& name,
                                                         const AST::TypeBase& frameType, const AST::TypeBase& accumulatorType, int size)
    {
        auto& allocator    = processor.context.allocator;
        auto& fn           = AST::createFunctionInModule (processor, frameType, processor.getStringPool().get (name));
        auto accumulators  = AST::addFunctionParameter (fn, accumulatorType, "accumulators", true, false);
        auto& block        = *fn.getMainBlock();

        auto element = [&] (const AST::ScopeBlock& b, AST::ValueBase& index) -> AST::ValueBase&
        {
            return AST::createGetElement (b.context, static_cast<AST::VariableReference&> (accumulators), index);
        };

        auto& result = AST::createLocalVariable (block, "result", frameType, element (block, allocator.createConstantInt32 (0)));

        addCountingLoop (fn, block, "i", size - 1, 1, [&] (AST::ScopeBlock& body, const AST::VariableDeclaration& i)
        {
            AST::addAssignment (body, element (body, SincKernelPosition::ref (body, i)),
                                element (body, AST::createAdd (body.context, SincKernelPosition::ref (body, i), allocator.createConstantInt32 (1))));
        });

        auto& zero = block.context.allocate<AST::Cast>();
        zero.targetType.createReferenceTo (frameType);
        AST::addAssignment (block, element (block, allocator.createConstantInt32 (size - 1)), zero);

        AST::addReturnStatement (block, SincKernelPosition::ref (block, result));
        return fn;
    }

    /// Returns a global table of a Kaiser-windowed sinc kernel, with its cutoff at the Nyquist
    /// frequency of the slower rate. It holds kernelTablePointsPerSample + 1 rows of
    /// 2 * halfWidth taps, where row r holds the kernel at k - halfWidth + r / kernelTablePointsPerSample.
    /// If asVectors is true, the taps are stored as vectors of four, so that four of them can be read at once.
    static AST::VariableDeclaration& getOrCreateKernelTable (AST::Namespace& rootNamespace, AST::InterpolationTypeEnum::Enum mode, bool asVectors)
    {
        auto halfWidth = FixedRateResampling::getKernelHalfWidth (mode);
        auto name = rootNamespace.getStringPool().get ("_fixedRateSincKernel" + std::to_string (halfWidth) + (asVectors ? "x4" : ""));

        if (auto existing = rootNamespace.findVariable (name))
            return *existing;

        auto& allocator = rootNamespace.context.allocator;
        auto pointsPerSample = FixedRateResampling::kernelTablePointsPerSample;
        auto taps = 2 * halfWidth;
        auto beta = FixedRateResampling::getKernelBeta (mode);

        auto besselI0 = [] (double x)
        {
            double sum = 1.0, term = 1.0;

            for (int k = 1; k < 64; ++k)
            {
                auto t = x / (2.0 * k);
                term *= t * t;
                sum += term;

                if (term < sum * 1.0e-17)
                    break;
            }

            return sum;
        };

        auto& vectorType = allocator.createVectorType (allocator.float32Type, 4);
        auto& tableType = asVectors ? AST::createArrayOfType (rootNamespace, vectorType, (pointsPerSample + 1) * taps / 4)
                                    : AST::createArrayOfType (rootNamespace, allocator.float32Type, (pointsPerSample + 1) * taps);
        auto& values = rootNamespace.context.allocate<AST::ConstantAggregate>();
        values.type.createReferenceTo (tableType);
        ptr<AST::ConstantAggregate> vector;

        for (int row = 0; row <= pointsPerSample; ++row)
        {
            for (int k = 0; k < taps; ++k)
            {
                if (asVectors && k % 4 == 0)
                {
                    vector = rootNamespace.context.allocate<AST::ConstantAggregate>();
                    vector->type.createReferenceTo (vectorType);
                    values.values.addChildObject (*vector);
                }

                auto x = std::abs (k - halfWidth + static_cast<double> (row) / pointsPerSample);
                double value = 0;

                if (x < halfWidth)
                {
                    auto sinc = x == 0 ? 1.0 : std::sin (pi * x) / (pi * x);
                    auto r = x / halfWidth;
                    value = sinc * besselI0 (beta * std::sqrt (1.0 - r * r)) / besselI0 (beta);
                }

                auto& constant = allocator.createConstantFloat32 (static_cast<float> (value));

                if (asVectors)
                    vector->values.addChildObject (constant);
                else
                    values.values.addChildObject (constant);
            }
        }

        auto& table = rootNamespace.context.allocate<AST::VariableDeclaration>();
        table.name = name;
        table.declaredType.createReferenceTo (tableType);
        table.initialValue.setChildObject (values);
        table.variableType = AST::VariableTypeEnum::Enum::state;
        table.isConstant = true;
        rootNamespace.constants.addChildObject (table);
        return table;
    }

    static std::string getOuterRateMemberName()             { return "_outerRate"; }
    static std::string getPhaseMemberName()                 { return "_phase"; }
    static std::string getSlowPeriodMemberName()            { return "_slowPeriod"; }
    static std::string getInputReachMemberName()            { return "_inputReach"; }
    static std::string getOutputReachMemberName()           { return "_outputReach"; }
    static std::string getInputIndexMemberName()            { return "_inputIndex"; }
    static std::string getOutputIndexMemberName()           { return "_outputIndex"; }
    static std::string getInputHistoryPositionMemberName()  { return "_inputHistoryPosition"; }
    static std::string getOutputHistoryPositionMemberName() { return "_outputHistoryPosition"; }
    static std::string getInputScatterGainMemberName()      { return "_inputScatterGain"; }
    static std::string getOutputScatterGainMemberName()     { return "_outputScatterGain"; }

    static constexpr double pi = 3.141592653589793238;

    /// The interpolation mode used for the input or output streams of a node, which must be the
    /// same for all its connections on that side
    static AST::InterpolationTypeEnum::Enum getFixedRateModeForSide (const EndpointInterpolationStrategy& strategy,
                                                                     const AST::ProcessorBase& processor, bool inputs)
    {
        auto mode = AST::InterpolationTypeEnum::Enum::none;

        for (auto& endpoint : processor.endpoints.iterateAs<AST::EndpointDeclaration>())
            if (endpoint.isStream() && static_cast<bool> (endpoint.isInput) == inputs)
                for (auto& v : strategy)
                    if (v.first->getName() == endpoint.getName())
                        if (mode == AST::InterpolationTypeEnum::Enum::none || v.second == AST::InterpolationTypeEnum::Enum::best)
                            mode = v.second;

        return FixedRateResampling::getMode (mode);
    }

    static AST::InterpolationTypeEnum::Enum getFixedRateStrategyForEndpoint (const EndpointInterpolationStrategy& strategy,
                                                                             const AST::EndpointDeclaration& endpoint)
    {
        auto isFloat = endpoint.getSingleDataType().isFloatOrVectorOfFloat();

        for (auto& v : strategy)
        {
            if (v.first->getName() == endpoint.getName())
            {
                if (! isFloat && v.second != AST::InterpolationTypeEnum::Enum::latch)
                    throwError (endpoint, Errors::invalidInterpolationType());

                return v.second;
            }
        }

        return isFloat ? AST::InterpolationTypeEnum::Enum::none
                       : AST::InterpolationTypeEnum::Enum::latch;
    }

    //==============================================================================
    static AST::InterpolationTypeEnum::Enum getStrategyForEndpoint (const EndpointInterpolationStrategy& strategy,
                                                                    AST::EndpointDeclaration& endpoint,
                                                                    bool isOversampling)
    {
        CMAJ_ASSERT (endpoint.isStream());

        for (auto& v : strategy)
        {
            if (v.first->getName() == endpoint.getName())
            {
                if (! endpoint.getSingleDataType().isFloatOrVectorOfFloat() &&
                      v.second != AST::InterpolationTypeEnum::Enum::latch)
                    throwError (endpoint, Errors::invalidInterpolationType());

                return v.second;
            }
        }

        if (! endpoint.getSingleDataType().isFloatOrVectorOfFloat())
            return AST::InterpolationTypeEnum::Enum::latch;

        if (isOversampling)
            return AST::InterpolationTypeEnum::Enum::sinc;

        if (endpoint.isInput)
            return AST::InterpolationTypeEnum::Enum::latch;

        return AST::InterpolationTypeEnum::Enum::linear;
    }
};

}
