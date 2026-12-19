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

/// Adds delays to the stream connections of each graph, so that the streams arriving at
/// each node line up with the one that has the most latency, and the streams arriving at
/// the graph's outputs line up with the graph's latency. Delays are rounded to the nearest
/// frame. Connections that already have a delay are neither counted nor changed. This must
/// run after chained connections have been split, and before delays are replaced by nodes.
///
/// If useRuntimeFrequency is true, a delay whose length depends on a rate that's only known
/// at runtime is a VariableStreamDelay node, whose length is calculated when the graph starts
/// by a generated node that reads processor.frequency, so processor properties must be
/// replaced again afterwards.
inline void compensateLatency (AST::Program& program, bool useRuntimeFrequency)
{
    using Model = GraphConnectivityModel;

    //==============================================================================
    /// Builds the code that calculates the latencies of a graph's nodes from the graph's frequency
    struct LatencyCode
    {
        LatencyCode (const Model& m, AST::ScopeBlock& b, const AST::VariableDeclaration& frequencyVariable, std::string prefix)
            : model (m), block (b), allocator (b.context.allocator), frequency (frequencyVariable), namePrefix (std::move (prefix))
        {}

        const AST::VariableDeclaration& getOutputLatency (const Model::Node& node)
        {
            if (auto found = outputLatencies.find (std::addressof (node)); found != outputLatencies.end())
                return *found->second;

            // A node can only be revisited along a chain of connections between elements of a node array
            if (std::find (inProgress.begin(), inProgress.end(), std::addressof (node)) != inProgress.end())
                return createVariable (allocator.createConstantFloat64 (0));

            inProgress.push_back (std::addressof (node));
            auto& inputLatency = getInputLatency (node);
            auto& result = createVariable (AST::createAdd (block.context, reference (inputLatency), getOwnLatency (node)));
            inProgress.pop_back();

            outputLatencies[std::addressof (node)] = std::addressof (result);
            return result;
        }

        const AST::VariableDeclaration& getInputLatency (const Model::Node& node)
        {
            std::vector<const Model::Node*> sourceNodes;

            for (auto& source : node.sources)
                sourceNodes.push_back (source.node.get());

            return getLatestArrival (sourceNodes);
        }

        /// The latest latency of the signals that come from these nodes (nullptr being a graph input)
        const AST::VariableDeclaration& getLatestArrival (const std::vector<const Model::Node*>& sourceNodes)
        {
            auto& latest = createVariable (allocator.createConstantFloat64 (0));

            for (auto sourceNode : sourceNodes)
            {
                if (sourceNode != nullptr)
                {
                    auto& arrival = getOutputLatency (*sourceNode);

                    block.addStatement (AST::createIfStatement (block.context,
                                                                AST::createBinaryOp (block.context, AST::BinaryOpTypeEnum::Enum::greaterThan,
                                                                                     reference (arrival), reference (latest)),
                                                                AST::createAssignment (block.context, reference (latest), reference (arrival))));
                }
            }

            return latest;
        }

        const AST::VariableDeclaration& getGraphLatency()
        {
            std::vector<const Model::Node*> outputNodes;

            for (auto& n : model.nodes)
                if (n.isDirectlyConnectedToOutput)
                    outputNodes.push_back (std::addressof (n));

            return getLatestArrival (outputNodes);
        }

        AST::VariableReference& reference (const AST::VariableDeclaration& v)
        {
            return AST::createVariableReference (block.context, v);
        }

        AST::VariableDeclaration& createVariable (AST::ValueBase& value)
        {
            return AST::createLocalVariable (block, namePrefix + std::to_string (nextVariableIndex++), allocator.float64Type, value);
        }

    private:
        const Model& model;
        AST::ScopeBlock& block;
        AST::Allocator& allocator;
        const AST::VariableDeclaration& frequency;
        std::string namePrefix;
        int nextVariableIndex = 0;
        std::unordered_map<const Model::Node*, const AST::VariableDeclaration*> outputLatencies;
        std::vector<const Model::Node*> inProgress;
        std::vector<std::unique_ptr<Model>> nestedModels;
        std::vector<std::unique_ptr<LatencyCode>> nestedGraphs;

        /// Mirrors Model::Node::getOwnLatency
        AST::ValueBase& getOwnLatency (const Model::Node& node)
        {
            auto& context = block.context;
            auto multiplier = node.node.getClockMultiplier();

            if (node.isResampledAtRuntimeRate())
            {
                auto& processor = *node.node.getProcessorType();
                auto nodeFrequency = *node.node.getFixedFrequency();
                auto innerLatency = processor.getLatency();
                auto halfWidths = FixedRateResampling::getTotalKernelHalfWidth (processor, node.inputInterpolationMode, node.outputInterpolationMode);

                // The node is bypassed when the rates match
                auto& parentRate = AST::createCast (allocator.int64Type, AST::createAdd (context, reference (frequency), allocator.createConstantFloat64 (0.5)));
                auto& ratesMatch = AST::createBinaryOp (context, AST::BinaryOpTypeEnum::Enum::equals,
                                                        parentRate, allocator.createConstantInt64 (std::llround (nodeFrequency)));

                auto& slowPeriod = AST::createTernary (context,
                                                       AST::createBinaryOp (context, AST::BinaryOpTypeEnum::Enum::greaterThan,
                                                                            reference (frequency), allocator.createConstantFloat64 (nodeFrequency)),
                                                       reference (frequency), allocator.createConstantFloat64 (nodeFrequency));

                auto& resampledLatency = AST::createDivide (context,
                                                            AST::createAdd (context,
                                                                            AST::createMultiply (context, allocator.createConstantFloat64 (halfWidths), slowPeriod),
                                                                            AST::createMultiply (context, allocator.createConstantFloat64 (innerLatency + 1.0), reference (frequency))),
                                                            allocator.createConstantFloat64 (nodeFrequency));

                return AST::createTernary (context, ratesMatch, allocator.createConstantFloat64 (innerLatency), resampledLatency);
            }

            if (auto graph = node.getNestedGraphAtParentRate())
            {
                auto& nestedModel = *nestedModels.emplace_back (std::make_unique<Model> (*graph));

                if (nestedModel.hasRuntimeLatency())
                {
                    auto& nestedFrequency = createVariable (AST::createMultiply (context, reference (frequency), allocator.createConstantFloat64 (multiplier)));
                    auto prefix = namePrefix + std::to_string (nextVariableIndex++) + "_";
                    auto& nested = *nestedGraphs.emplace_back (std::make_unique<LatencyCode> (nestedModel, block, nestedFrequency, prefix));

                    return AST::createDivide (context, reference (nested.getGraphLatency()), allocator.createConstantFloat64 (multiplier));
                }
            }

            return allocator.createConstantFloat64 (node.getOwnLatency ({}));
        }
    };

    //==============================================================================
    struct CompensateLatency  : public passes::PassAvoidingGenericFunctionsAndModules
    {
        using super = PassAvoidingGenericFunctionsAndModules;
        using super::visit;

        CompensateLatency (AST::Program& p, bool runtime) : super (p), useRuntimeFrequency (runtime) {}

        CMAJ_DO_NOT_VISIT_CONSTANTS

        void visit (AST::Graph& graph) override
        {
            super::visit (graph);

            Model model (graph);
            Model::LatencyCalculator calculator ({});
            Model::RuntimeDependencies runtime;
            auto hasRuntimeLatency = useRuntimeFrequency && model.hasRuntimeLatency();

            auto dependsOnRuntimeRate = [&] (const Model::Node::Source& source)
            {
                return hasRuntimeLatency && source.node != nullptr && runtime.dependsOnRuntimeRate (*source.node);
            };

            for (auto& node : model.nodes)
            {
                auto target = calculator.getInputLatency (node);
                auto targetIsRuntime = hasRuntimeLatency && runtime.anySourceDependsOnRuntimeRate (node);

                for (auto& source : node.sources)
                    addRequiredDelay (source, std::addressof (node), target - calculator.getArrivalLatency (source),
                                      targetIsRuntime || dependsOnRuntimeRate (source));
            }

            auto graphLatency = model.calculateTotalDelay();
            bool graphLatencyIsRuntime = false;

            for (auto& source : model.outputs)
                graphLatencyIsRuntime = graphLatencyIsRuntime || dependsOnRuntimeRate (source);

            for (auto& source : model.outputs)
                addRequiredDelay (source, nullptr, graphLatency - calculator.getArrivalLatency (source), graphLatencyIsRuntime);

            if (hasRuntimeLatency)
                maxRuntimeDelay = static_cast<int32_t> (std::ceil (model.calculateTotalDelay (model.getMaxRuntimeFrequency() + 1.0))) + 1;

            currentModel = std::addressof (model);
            planDelays (graph, graph.connections);

            if (latencyCalculator != nullptr)
            {
                latencyCalculator->finish();
                pendingEdits.push_back ([&graph, &node = *latencyCalculator->node] { graph.nodes.addReference (node); });
            }

            latencyCalculator.reset();
            requiredDelays.clear();
            currentModel = nullptr;
        }

        /// The graphs are only changed once they've all been analysed, because a graph's
        /// analysis also reads the graphs that it contains
        void applyEdits()
        {
            for (auto& edit : pendingEdits)
                edit();

            pendingEdits.clear();
        }

    private:
        const bool useRuntimeFrequency;
        int nextProcessorIndex = 0;
        std::vector<std::function<void()>> pendingEdits;

        struct RequiredDelay
        {
            int64_t frames = 0;
            bool atRuntime = false;
            const Model::Node* sourceNode = nullptr;
            const Model::Node* destNode = nullptr;   // nullptr for the graph's outputs
        };

        using DelayKey = std::tuple<const AST::Connection*, const AST::EndpointInstance*, const AST::EndpointInstance*>;
        std::map<DelayKey, RequiredDelay> requiredDelays;
        const Model* currentModel = nullptr;
        int32_t maxRuntimeDelay = 0;

        void addRequiredDelay (const Model::Node::Source& source, const Model::Node* destNode, double latencyDifference, bool atRuntime)
        {
            if (auto destEndpoint = source.destEndpointInstance.getEndpoint (false))
                if (destEndpoint->isStream())
                    requiredDelays[{ std::addressof (source.connection),
                                     std::addressof (source.sourceEndpointInstance),
                                     std::addressof (source.destEndpointInstance) }]
                        = { std::llround (latencyDifference), atRuntime, source.node.get(), destNode };
        }

        /// The delay needed between one of a connection's sources and one of its dests
        struct PairDelay
        {
            int64_t frames = 0;
            bool atRuntime = false;
            std::vector<const Model::Node*> sourceNodes;
            const Model::Node* destNode = nullptr;
        };

        /// A source expression that reads several endpoints is delayed to line up with the latest of them
        PairDelay getRequiredDelay (const AST::Connection& connection, const AST::Property& source, const AST::Property& dest)
        {
            auto& destEndpoint = Model::getDestEndpoint (dest);
            std::optional<int64_t> frames;
            PairDelay result;

            for (auto sourceEndpoint : Model::getSourceEndpoints (source))
            {
                auto found = requiredDelays.find ({ std::addressof (connection), std::addressof (sourceEndpoint.get()), std::addressof (destEndpoint) });

                if (found != requiredDelays.end())
                {
                    frames = frames ? std::min (*frames, found->second.frames) : found->second.frames;
                    result.atRuntime = result.atRuntime || found->second.atRuntime;
                    result.sourceNodes.push_back (found->second.sourceNode);
                    result.destNode = found->second.destNode;
                }
            }

            result.frames = std::max (int64_t (0), frames.value_or (0));
            return result;
        }

        void planDelays (AST::Graph& graph, AST::ListProperty& connectionList)
        {
            for (auto& item : connectionList)
            {
                if (auto list = item->getAsObjectType<AST::ConnectionList>())
                    planDelays (graph, list->connections);
                else if (auto connection = item->getAsObjectType<AST::Connection>())
                    planDelays (graph, connectionList, *connection);
            }
        }

        void planDelays (AST::Graph& graph, AST::ListProperty& connectionList, AST::Connection& connection)
        {
            if (connection.delayLength != nullptr)
                return;

            for (auto& source : connection.sources)
                if (AST::castToSkippingReferences<AST::Connection> (source) != nullptr)
                    return;

            auto numSources = connection.sources.size();
            auto numDests = connection.dests.size();
            std::vector<PairDelay> delays;
            delays.reserve (numSources * numDests);

            for (auto& source : connection.sources)
                for (auto& dest : connection.dests)
                    delays.push_back (getRequiredDelay (connection, source, dest));

            bool anyAtRuntime = std::any_of (delays.begin(), delays.end(), [] (auto& d) { return d.atRuntime; });

            if (! anyAtRuntime && std::all_of (delays.begin(), delays.end(), [&] (auto& d) { return d.frames == delays.front().frames; }))
            {
                if (auto frames = delays.front().frames; frames > 0)
                    pendingEdits.push_back ([&graph, &connection, frames] { setDelay (graph, connection, frames); });

                return;
            }

            // The sources and dests need different delays, so each pair gets its own connection
            std::vector<std::function<void()>> pairEdits;

            for (size_t s = 0; s < numSources; ++s)
            {
                for (size_t d = 0; d < numDests; ++d)
                {
                    auto& source = connection.sources[s].getObjectRef();
                    auto& dest = connection.dests[d];
                    auto& delay = delays[s * numDests + d];

                    if (delay.atRuntime)
                    {
                        pairEdits.push_back (planRuntimeDelay (graph, connectionList, connection, source, dest, delay));
                    }
                    else
                    {
                        pairEdits.push_back ([&graph, &connectionList, &connection, &source, &destObject = dest.getObjectRef(), frames = delay.frames]
                        {
                            auto& newConnection = createConnection (graph, connection, source, destObject);
                            setDelay (graph, newConnection, frames);
                            connectionList.addReference (newConnection);
                        });
                    }
                }
            }

            pendingEdits.push_back ([pairEdits, &connectionList, &connection]
            {
                for (auto& edit : pairEdits)
                    edit();

                connectionList.removeObject (connection);
            });
        }

        static AST::Connection& createConnection (AST::Graph& graph, const AST::Connection& original,
                                                  const AST::Object& source, const AST::Object& dest)
        {
            auto& connection = graph.allocateChild<AST::Connection>();
            connection.sources.addReference (source);
            connection.dests.addReference (dest);
            connection.interpolation = original.interpolation.get();
            return connection;
        }

        static void setDelay (AST::Graph& graph, AST::Connection& connection, int64_t delay)
        {
            if (delay > 0)
                connection.delayLength.setChildObject (graph.context.allocator.createConstantInt32 (static_cast<int32_t> (delay)));
        }

        //==============================================================================
        /// The node that calculates the lengths of a graph's runtime delays when it starts
        struct LatencyCalculatorNode
        {
            LatencyCalculatorNode (AST::Graph& g, const Model& model, int index)
                : graph (g), allocator (g.context.allocator)
            {
                auto& ns = *graph.findParentOfType<AST::Namespace>();
                processor = AST::createProcessorInNamespace (ns, ns.getStringPool().get ("_LatencyCompensation" + std::to_string (index)));
                block = AST::createFunctionInModule (*processor, allocator.createVoidType(), "main").getMainBlock();

                auto& frequencyProperty = block->context.allocate<AST::ProcessorProperty>();
                frequencyProperty.property = AST::ProcessorPropertyEnum::Enum::frequency;
                auto& frequency = AST::createLocalVariable (*block, "frequency", allocator.float64Type, frequencyProperty);

                code = std::make_unique<LatencyCode> (model, *block, frequency, "latency");

                node = graph.allocateChild<AST::GraphNode>();
                node->nodeName = graph.getStringPool().get ("_latencyCompensation");
                node->processorType.createReferenceTo (*processor);
            }

            /// Adds an output that sends the length of a delay, and returns it
            AST::EndpointDeclaration& addDelayLength (const PairDelay& delay)
            {
                auto& target = delay.destNode != nullptr ? code->getInputLatency (*delay.destNode)
                                                         : code->getGraphLatency();
                auto& arrival = code->getLatestArrival (delay.sourceNodes);

                auto& context = block->context;
                auto& difference = code->createVariable (AST::createSubtract (context, code->reference (target), code->reference (arrival)));

                auto& frames = AST::createTernary (context,
                                                   AST::createBinaryOp (context, AST::BinaryOpTypeEnum::Enum::greaterThan,
                                                                        code->reference (difference), allocator.createConstantFloat64 (0)),
                                                   AST::createCast (allocator.int32Type,
                                                                    AST::createAdd (context, code->reference (difference), allocator.createConstantFloat64 (0.5))),
                                                   allocator.createConstantInt32 (0));

                AST::ObjectRefVector<const AST::TypeBase> types;
                types.push_back (allocator.int32Type);

                auto& endpoint = AST::createEndpointDeclaration (*processor, processor->getStringPool().get ("delay" + std::to_string (numDelays++)),
                                                                 false, AST::EndpointTypeEnum::Enum::event, types);

                block->addStatement (AST::createWriteToEndpoint (context, AST::createEndpointInstance (*block, endpoint), {}, frames));
                return endpoint;
            }

            /// Once the lengths have been sent, the node has nothing more to do
            void finish()
            {
                auto& loopBlock = block->allocateChild<AST::ScopeBlock>();
                loopBlock.addStatement (loopBlock.allocateChild<AST::Advance>());

                auto& loopStatement = block->allocateChild<AST::LoopStatement>();
                loopStatement.body.referTo (loopBlock);
                block->addStatement (loopStatement);
            }

            AST::Graph& graph;
            AST::Allocator& allocator;
            ptr<AST::Processor> processor;
            ptr<AST::ScopeBlock> block;
            ptr<AST::GraphNode> node;
            std::unique_ptr<LatencyCode> code;
            int numDelays = 0;
        };

        std::unique_ptr<LatencyCalculatorNode> latencyCalculator;
        int nextRuntimeDelayIndex = 1;

        /// Adds the code that calculates the delay's length, and returns the edit that replaces
        /// source -> dest with source -> VariableStreamDelay -> dest, with the length sent by the
        /// graph's latency calculator node
        std::function<void()> planRuntimeDelay (AST::Graph& graph, AST::ListProperty& connectionList, const AST::Connection& original,
                                                const AST::Object& source, const AST::Property& dest, const PairDelay& delay)
        {
            if (latencyCalculator == nullptr)
                latencyCalculator = std::make_unique<LatencyCalculatorNode> (graph, *currentModel, nextProcessorIndex++);

            auto& lengthEndpoint = latencyCalculator->addDelayLength (delay);
            auto& calculatorNode = *latencyCalculator->node;
            auto& destType = Model::getDestEndpoint (dest).getEndpoint (false)->getSingleDataType();
            auto delayNodeName = "_compensationDelay" + std::to_string (nextRuntimeDelayIndex++);

            return [&graph, &connectionList, &original, &source, &destObject = dest.getObjectRef(), &lengthEndpoint,
                    &calculatorNode, &destType, delayNodeName, maxDelay = maxRuntimeDelay]
            {
                addRuntimeDelay (graph, connectionList, original, source, destObject, lengthEndpoint, calculatorNode, destType, delayNodeName, maxDelay);
            };
        }

        static void addRuntimeDelay (AST::Graph& graph, AST::ListProperty& connectionList, const AST::Connection& original,
                                     const AST::Object& source, const AST::Object& dest, const AST::EndpointDeclaration& lengthEndpoint,
                                     AST::GraphNode& calculatorNode, const AST::TypeBase& destType, const std::string& delayNodeName, int32_t maxDelay)
        {
            auto& context = graph.context;

            auto& args = graph.allocateChild<AST::ExpressionList>();
            args.items.addReference (destType);
            args.items.addChildObject (context.allocator.createConstantInt32 (maxDelay));

            auto& delayProcessor = graph.allocateChild<AST::CallOrCast>();
            delayProcessor.functionOrType.referTo (AST::createIdentifierPath (context, { getRootNamespaceName(), getStdLibraryNamespaceName(),
                                                                                       "intrinsics", "delay", "VariableStreamDelay" }));
            delayProcessor.arguments.referTo (args);

            auto& delayNode = graph.allocateChild<AST::GraphNode>();
            delayNode.nodeName = graph.getStringPool().get (delayNodeName);
            delayNode.processorType.referTo (delayProcessor);
            graph.nodes.addReference (delayNode);

            auto& toDelay = graph.allocateChild<AST::Connection>();
            toDelay.sources.addReference (source);
            toDelay.dests.addChildObject (createEndpointPath (context, delayNodeName, "in"));
            toDelay.interpolation = original.interpolation.get();
            connectionList.addReference (toDelay);

            auto& fromDelay = graph.allocateChild<AST::Connection>();
            fromDelay.sources.addChildObject (createEndpointPath (context, delayNodeName, "out"));
            fromDelay.dests.addReference (dest);
            fromDelay.interpolation = original.interpolation.get();
            connectionList.addReference (fromDelay);

            auto& lengthSource = context.allocate<AST::EndpointInstance>();
            lengthSource.endpoint.createReferenceTo (lengthEndpoint);
            lengthSource.node.createReferenceTo (calculatorNode);

            auto& length = graph.allocateChild<AST::Connection>();
            length.sources.addChildObject (lengthSource);
            length.dests.addChildObject (createEndpointPath (context, delayNodeName, "delayLength"));
            connectionList.addReference (length);
        }

        /// Creates "node.endpoint", to be resolved like one that was parsed
        static AST::Expression& createEndpointPath (const AST::ObjectContext& context, std::string_view nodeName, std::string_view endpointName)
        {
            auto& node = context.allocate<AST::Identifier>();
            node.name = context.allocator.strings.stringPool.get (nodeName);

            auto& endpoint = context.allocate<AST::Identifier>();
            endpoint.name = context.allocator.strings.stringPool.get (endpointName);

            auto& dot = context.allocate<AST::DotOperator>();
            dot.lhs.setChildObject (node);
            dot.rhs.setChildObject (endpoint);
            return dot;
        }
    };

    CompensateLatency pass (program, useRuntimeFrequency);
    pass.visitObject (program.rootNamespace);
    pass.applyEdits();
}

}
