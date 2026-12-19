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

#pragma once

namespace cmaj
{

//==============================================================================
/// Settings shared by the code that resamples the streams of fixed-frequency nodes
/// and the code that calculates their latency.
struct FixedRateResampling
{
    /// Turns the interpolation mode requested for one side of a node into the one used
    static AST::InterpolationTypeEnum::Enum getMode (AST::InterpolationTypeEnum::Enum requested)
    {
        if (requested == AST::InterpolationTypeEnum::Enum::none)
            return AST::InterpolationTypeEnum::Enum::sinc;

        if (requested == AST::InterpolationTypeEnum::Enum::fast)
            return AST::InterpolationTypeEnum::Enum::linear;

        return requested;
    }

    /// The half-width of the sinc kernel, in samples at the slower of the two rates
    static int getKernelHalfWidth (AST::InterpolationTypeEnum::Enum mode)
    {
        if (mode == AST::InterpolationTypeEnum::Enum::sinc)  return 16;
        if (mode == AST::InterpolationTypeEnum::Enum::best)  return 32;

        return 0;
    }

    /// The Kaiser window beta for the sinc kernel
    static double getKernelBeta (AST::InterpolationTypeEnum::Enum mode)
    {
        return mode == AST::InterpolationTypeEnum::Enum::best ? 10.0 : 7.0;
    }

    static constexpr int kernelTablePointsPerSample = 512;

    static bool hasFloatStreams (const AST::ProcessorBase& processor, bool inputs)
    {
        for (auto& endpoint : processor.endpoints.iterateAs<AST::EndpointDeclaration>())
            if (endpoint.isStream() && endpoint.isInput == inputs && endpoint.getSingleDataType().isFloatOrVectorOfFloat())
                return true;

        return false;
    }

    /// The node's latency in frames of its parent, at the given parent frequency. If the frequencies
    /// are the same, its streams are passed straight through, so add no latency.
    static double getLatency (const AST::GraphNode& node, double parentFrequency,
                              AST::InterpolationTypeEnum::Enum inputMode, AST::InterpolationTypeEnum::Enum outputMode)
    {
        auto& processor = *node.getProcessorType();
        auto nodeFrequency = *node.getFixedFrequency();

        if (std::llround (parentFrequency) == std::llround (nodeFrequency))
            return processor.getLatency();

        auto slowPeriod = std::max (nodeFrequency, parentFrequency);

        // In units of 1 / (parentFrequency * nodeFrequency) seconds, a parent frame lasts nodeFrequency
        // units, and a frame of the node lasts parentFrequency units
        auto delay = getTotalKernelHalfWidth (processor, inputMode, outputMode) * slowPeriod
                       + (processor.getLatency() + 1.0) * parentFrequency;

        return delay / nodeFrequency;
    }

    /// The half-widths of the input and output sinc kernels added together
    static int getTotalKernelHalfWidth (const AST::ProcessorBase& processor,
                                        AST::InterpolationTypeEnum::Enum inputMode, AST::InterpolationTypeEnum::Enum outputMode)
    {
        auto inputHalfWidth  = hasFloatStreams (processor, true)  ? getKernelHalfWidth (getMode (inputMode))  : 0;
        auto outputHalfWidth = hasFloatStreams (processor, false) ? getKernelHalfWidth (getMode (outputMode)) : 0;
        return inputHalfWidth + outputHalfWidth;
    }
};

//==============================================================================
struct GraphConnectivityModel
{
    GraphConnectivityModel() = default;

    /// By default, delayed connections are skipped: the cycle check, latency calculation and
    /// unused-node removal all depend on that, because a delay is what makes feedback legal.
    /// Set includeDelayedConnections to have them reported as sources too (callers can tell
    /// them apart using Source::isDelayed()).
    GraphConnectivityModel (const AST::Graph& graph, bool shouldIncludeDelayedConnections = false)
        : includeDelayedConnections (shouldIncludeDelayedConnections)
    {
        for (auto& node : graph.nodes)
            addNode (AST::castToRefSkippingReferences<AST::GraphNode> (node));

        graph.visitConnections ([&] (const AST::Connection& connection)
        {
            addConnection (connection);
        });

        for (auto& n : nodes)
            if (n.isDirectlyConnectedToOutput)
                n.setIndirectConnectionFlag();
    }

    static AST::ObjectRefVector<const AST::EndpointInstance> getUsedEndpointInstances (AST::ValueBase& source)
    {
        AST::ObjectRefVector<const AST::EndpointInstance> endpointInstances;

        source.visitObjectsInScope ([&] (const AST::Object& o)
        {
            if (auto r = o.getAsReadFromEndpoint())
            {
                endpointInstances.push_back (*AST::castToSkippingReferences<AST::EndpointInstance> (r->endpointInstance));
            }
        });

        return endpointInstances;
    }

    //==============================================================================
    struct Node
    {
        struct Source
        {
            ptr<Node> node;
            const AST::Connection& connection;
            const AST::EndpointInstance& sourceEndpointInstance;
            const AST::EndpointInstance& destEndpointInstance;

            bool isDelayed() const      { return connection.delayLength != nullptr; }
        };

        const AST::GraphNode& node;
        choc::SmallVector<Source, 4> sources;
        bool isDirectlyConnectedToOutput = false, isIndirectlyConnnectedToOutput = false;

        AST::InterpolationTypeEnum::Enum inputInterpolationMode  = AST::InterpolationTypeEnum::Enum::none,
                                         outputInterpolationMode = AST::InterpolationTypeEnum::Enum::none;

        AST::InterpolationTypeEnum::Enum getInputInterpolationMode (bool isUpsampling) const
        {
            if (inputInterpolationMode == AST::InterpolationTypeEnum::Enum::none)
                return isUpsampling ? AST::InterpolationTypeEnum::Enum::sinc
                                    : AST::InterpolationTypeEnum::Enum::latch;

            return inputInterpolationMode;
        }

        AST::InterpolationTypeEnum::Enum getOutputInterpolationMode (bool isUpsampling) const
        {
            if (outputInterpolationMode == AST::InterpolationTypeEnum::Enum::none)
                return isUpsampling ? AST::InterpolationTypeEnum::Enum::sinc
                                    : AST::InterpolationTypeEnum::Enum::linear;

            return outputInterpolationMode;
        }

        /// The latency that this node itself adds, in frames of its parent graph. If graphFrequency
        /// is given, it's the parent graph's real frequency, which is used instead of the nominal one
        /// for anything whose rate is only known at runtime.
        double getOwnLatency (std::optional<double> graphFrequency) const
        {
            if (node.needsResampling() && node.getFixedFrequency())
            {
                auto parentFrequency = (graphFrequency && node.parentFrequencyMultiplier != 0)
                                          ? *graphFrequency : node.nominalParentFrequency.get();

                return FixedRateResampling::getLatency (node, parentFrequency, inputInterpolationMode, outputInterpolationMode);
            }

            auto multiplier = node.getClockMultiplier();

            if (graphFrequency)
                if (auto graph = getNestedGraphAtParentRate())
                    return GraphConnectivityModel (*graph).calculateTotalDelay (*graphFrequency * multiplier) / multiplier;

            return node.getProcessorType()->getLatency() / multiplier;
        }

        /// True if this node is resampled from a parent rate that's only known at runtime
        bool isResampledAtRuntimeRate() const
        {
            return node.needsResampling() && node.getFixedFrequency() && node.parentFrequencyMultiplier != 0;
        }

        /// The nested graph that this node runs at its parent's rate (or a multiple of it), if it is one
        ptr<const AST::Graph> getNestedGraphAtParentRate() const
        {
            if (! node.hasFixedFrequency())
                if (auto graph = node.getProcessorType()->getAsGraph())
                    return *graph;

            return {};
        }

        /// True if the latency that this node itself adds depends on a rate that's only known at runtime
        bool hasRuntimeLatency() const
        {
            if (isResampledAtRuntimeRate())
                return true;

            if (auto graph = getNestedGraphAtParentRate())
                return GraphConnectivityModel (*graph).hasRuntimeLatency();

            return false;
        }

        void setIndirectConnectionFlag()
        {
            if (! isIndirectlyConnnectedToOutput)
            {
                isIndirectlyConnnectedToOutput = true;

                for (auto& s : sources)
                    if (s.node)
                        s.node->setIndirectConnectionFlag();
            }
        }
    };

    std::vector<Node> nodes;
    std::vector<Node::Source> outputs;
    bool includeDelayedConnections = false;

    //==============================================================================
    void addNode (const AST::GraphNode& node)
    {
        nodes.push_back ({ node });
    }

    void addConnection (const AST::Connection& c)
    {
        if (c.delayLength != nullptr && ! includeDelayedConnections)
            return;

        for (auto& source : c.sources)
        {
            if (auto conn = AST::castToSkippingReferences<AST::Connection> (source))
            {
                addConnection (*conn);
                continue;
            }

            for (auto sourceEndpoint : getSourceEndpoints (source))
            {
                auto sourceNode = getNodeOf (sourceEndpoint);

                for (auto& dest : c.dests)
                {
                    auto& destEndpoint = getDestEndpoint (dest);
                    addConnection (c, sourceNode, getNodeOf (destEndpoint), sourceEndpoint, destEndpoint);
                }
            }
        }
    }

    /// The endpoints that one of a connection's sources reads
    static AST::ObjectRefVector<const AST::EndpointInstance> getSourceEndpoints (const AST::Property& source)
    {
        AST::ObjectRefVector<const AST::EndpointInstance> sourceEndpoints;

        if (auto element = AST::castToSkippingReferences<AST::GetElement> (source))
        {
            if (auto value = AST::castToSkippingReferences<AST::ValueBase> (element->parent))
                sourceEndpoints = getUsedEndpointInstances (*value);
            else
                sourceEndpoints.push_back (*AST::castToSkippingReferences<AST::EndpointInstance> (element->parent));
        }
        else if (auto instance = AST::castToSkippingReferences<AST::EndpointInstance> (source))
        {
            sourceEndpoints.push_back (*instance);
        }
        else if (auto value = AST::castToSkippingReferences<AST::ValueBase> (source))
        {
            sourceEndpoints = getUsedEndpointInstances (*value);
        }

        return sourceEndpoints;
    }

    /// The endpoint that one of a connection's dests writes to
    static AST::EndpointInstance& getDestEndpoint (const AST::Property& dest)
    {
        if (auto element = AST::castToSkippingReferences<AST::GetElement> (dest))
            return *AST::castToSkippingReferences<AST::EndpointInstance> (element->parent);

        return *AST::castToSkippingReferences<AST::EndpointInstance> (dest);
    }

    /// The node that an endpoint instance belongs to, or nullptr for one of the graph's own endpoints
    static ptr<const AST::GraphNode> getNodeOf (const AST::EndpointInstance& endpoint)
    {
        if (auto node = AST::castToSkippingReferences<AST::GraphNode> (endpoint.node))
            return node;

        if (auto element = AST::castToSkippingReferences<AST::GetElement> (endpoint.node))
            return AST::castToSkippingReferences<AST::GraphNode> (element->parent);

        return {};
    }

    void addConnection (const AST::Connection& c,
                        ptr<const AST::GraphNode> source,
                        ptr<const AST::GraphNode> dest,
                        const AST::EndpointInstance& sourceEndpointInstance,
                        const AST::EndpointInstance& destEndpointInstance)
    {
        if (dest != nullptr)
            getNode (dest).sources.push_back ({ findNode (source), c, sourceEndpointInstance, destEndpointInstance });
        else
            outputs.push_back ({ findNode (source), c, sourceEndpointInstance, destEndpointInstance });

        if (dest != nullptr)
            applyInterpolationMode (getNode (dest), c, true);

        if (source != nullptr)
        {
            auto& sourceNode = getNode (source);
            applyInterpolationMode (sourceNode, c, false);

            if (dest == nullptr)
                sourceNode.isDirectlyConnectedToOutput = true;
        }
    }

    void checkAndThrowErrorIfCycleFound() const
    {
        std::vector<VisitedNode> visited;
        visited.reserve (nodes.size());

        for (auto& node : nodes)
        {
            followConnections ({}, node, {}, visited);
            CMAJ_ASSERT (visited.empty());
        }
    }

    //==============================================================================
    /// Calculates the latencies of the nodes and connections in the graph, in frames of the
    /// graph. If graphFrequency is given, it's the graph's real frequency, which is used
    /// instead of the nominal one for anything whose rate is only known at runtime.
    struct LatencyCalculator
    {
        LatencyCalculator (std::optional<double> f) : graphFrequency (f) {}

        /// The latency of the signal at the node's outputs
        double getOutputLatency (const Node& node)
        {
            if (auto found = outputLatencies.find (std::addressof (node)); found != outputLatencies.end())
                return found->second;

            // A node can only be revisited along a chain of connections between elements of a node array
            if (std::find (inProgress.begin(), inProgress.end(), std::addressof (node)) != inProgress.end())
            {
                ++numRevisits;
                return 0;
            }

            auto revisitsBefore = numRevisits;
            inProgress.push_back (std::addressof (node));
            auto latency = getInputLatency (node) + node.getOwnLatency (graphFrequency);
            inProgress.pop_back();

            // A result that depends on where the chain was entered can't be reused
            if (numRevisits == revisitsBefore)
                outputLatencies[std::addressof (node)] = latency;

            return latency;
        }

        /// The latency of the latest signal arriving at any of the node's inputs
        double getInputLatency (const Node& node)
        {
            double longest = 0;

            for (auto& source : node.sources)
                longest = std::max (longest, getArrivalLatency (source));

            return longest;
        }

        /// The latency of the signal that a connection delivers
        double getArrivalLatency (const Node::Source& source)
        {
            return source.node != nullptr ? getOutputLatency (*source.node) : 0.0;
        }

        const std::optional<double> graphFrequency;

    private:
        std::unordered_map<const Node*, double> outputLatencies;
        std::vector<const Node*> inProgress;
        size_t numRevisits = 0;
    };

    /// The graph's latency: the longest latency of any of its outputs
    double calculateTotalDelay (std::optional<double> graphFrequency = {}) const
    {
        LatencyCalculator calculator (graphFrequency);
        double longest = 0;

        for (auto& n : nodes)
            if (n.isDirectlyConnectedToOutput)
                longest = std::max (longest, calculator.getOutputLatency (n));

        return longest;
    }

    /// True if any node's latency depends on a rate that's only known at runtime
    bool hasRuntimeLatency() const
    {
        for (auto& n : nodes)
            if (n.hasRuntimeLatency())
                return true;

        return false;
    }

    /// The highest frequency that the graph can run at, if its latency depends on a
    /// rate that's only known at runtime, or 0 if it doesn't
    double getMaxRuntimeFrequency() const
    {
        for (auto& n : nodes)
        {
            if (n.isResampledAtRuntimeRate())
                return n.node.maxParentFrequency;

            if (auto graph = n.getNestedGraphAtParentRate())
                if (auto f = GraphConnectivityModel (*graph).getMaxRuntimeFrequency(); f > 0)
                    return f / n.node.getClockMultiplier();
        }

        return 0;
    }

    /// Finds which nodes' output latencies depend on a rate that's only known at runtime
    struct RuntimeDependencies
    {
        bool dependsOnRuntimeRate (const Node& node)
        {
            if (auto found = results.find (std::addressof (node)); found != results.end())
                return found->second;

            if (std::find (inProgress.begin(), inProgress.end(), std::addressof (node)) != inProgress.end())
                return false;

            inProgress.push_back (std::addressof (node));
            auto result = node.hasRuntimeLatency() || anySourceDependsOnRuntimeRate (node);
            inProgress.pop_back();

            results[std::addressof (node)] = result;
            return result;
        }

        bool anySourceDependsOnRuntimeRate (const Node& node)
        {
            for (auto& source : node.sources)
                if (source.node != nullptr && dependsOnRuntimeRate (*source.node))
                    return true;

            return false;
        }

    private:
        std::unordered_map<const Node*, bool> results;
        std::vector<const Node*> inProgress;
    };

private:

    ptr<Node> findNode (ptr<const AST::GraphNode> node)
    {
        if (node)
            for (auto& n : nodes)
                if (std::addressof (n.node) == std::addressof (*node))
                    return n;

        return {};
    }

    Node& getNode (ptr<const AST::GraphNode> node)
    {
        auto n = findNode (node);
        CMAJ_ASSERT (n != nullptr);
        return *n;
    }

    struct VisitedNode
    {
        const Node* node;
        std::optional<int> element;

        bool operator== (const VisitedNode& other) const
        {
            return node == other.node && element == other.element;
        }
    };

    static std::optional<int> getElementIndex (const AST::EndpointInstance& endpointInstance)
    {
        if (auto index = endpointInstance.getNodeIndex())
            if (auto folded = AST::getAsFoldedConstant (*index))
                return folded->getAsInt32();

        return {};
    }

    static std::string getCycleNameList (const std::vector<VisitedNode>& cycle)
    {
        std::vector<std::string> names;

        for (auto& node : cycle)
        {
            auto name = std::string (node.node->node.getOriginalName());

            if (node.element)
                name += "[" + std::to_string (*node.element) + "]";

            names.push_back (name);
        }

        names.push_back (names.front());
        std::reverse (names.begin(), names.end());
        return choc::text::joinStrings (names, " -> ");
    }

    static void followConnections (ptr<const AST::Connection> connection, const Node& node,
                                   std::optional<int> element, std::vector<VisitedNode>& visited)
    {
        VisitedNode state { std::addressof (node), element };

        auto existing = std::find (visited.begin(), visited.end(), state);

        if (existing != visited.end())
            throwError (*connection, Errors::feedbackInGraph (getCycleNameList (std::vector<VisitedNode> (existing, visited.end()))));

        visited.push_back (state);

        for (auto& source : node.sources)
        {
            if (source.node)
            {
                auto destElement = getElementIndex (source.destEndpointInstance);

                if (element && destElement && *element != *destElement)
                    continue;

                followConnections (source.connection, *source.node,
                                   getElementIndex (source.sourceEndpointInstance), visited);
            }
        }

        visited.pop_back();
    }

    static void applyInterpolationMode (Node& node, const AST::Connection& connection, bool isInput)
    {
        auto& currentMode = isInput ? node.inputInterpolationMode : node.outputInterpolationMode;
        auto newMode = connection.interpolation.get();

        if (newMode == AST::InterpolationTypeEnum::Enum::none)
            return;

        if (currentMode == AST::InterpolationTypeEnum::Enum::none)
        {
            currentMode = newMode;
            return;
        }

        auto isSpecificInterpolationMode = [] (auto mode)
        {
            return mode == AST::InterpolationTypeEnum::Enum::latch
                || mode == AST::InterpolationTypeEnum::Enum::linear
                || mode == AST::InterpolationTypeEnum::Enum::sinc;
        };

        if (isSpecificInterpolationMode (currentMode) || isSpecificInterpolationMode (newMode))
        {
            if (currentMode != newMode)
                throwError (connection, isInput ? Errors::incompatibleInputInterpolationTypes (node.node.getName())
                                                : Errors::incompatibleOutputInterpolationTypes (node.node.getName()));
        }
        else
        {
            if (newMode == AST::InterpolationTypeEnum::Enum::best)
                currentMode = newMode;
        }
    }
};

inline double AST::Graph::getLatency() const
{
    return GraphConnectivityModel (*this).calculateTotalDelay();
}


}
