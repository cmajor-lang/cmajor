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

        auto inputHalfWidth  = hasFloatStreams (processor, true)  ? getKernelHalfWidth (getMode (inputMode))  : 0;
        auto outputHalfWidth = hasFloatStreams (processor, false) ? getKernelHalfWidth (getMode (outputMode)) : 0;

        // In units of 1 / (parentFrequency * nodeFrequency) seconds, a parent frame lasts nodeFrequency
        // units, and a frame of the node lasts parentFrequency units
        auto delay = (inputHalfWidth + outputHalfWidth) * slowPeriod
                       + (processor.getLatency() + 1.0) * parentFrequency;

        return delay / nodeFrequency;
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

        double getLongestDelayFromSource (std::vector<const Node*>& visited) const
        {
            if (std::find (visited.begin(), visited.end(), this) != visited.end())
                return 0;

            double longest = 0;
            visited.push_back (this);

            for (auto& source : sources)
                if (source.node)
                    longest = std::max (longest, source.node->getLongestDelayFromSource (visited));

            visited.pop_back();

            if (node.needsResampling() && node.getFixedFrequency())
                return longest + FixedRateResampling::getLatency (node, node.nominalParentFrequency,
                                                                  inputInterpolationMode, outputInterpolationMode);

            return longest + node.getProcessorType()->getLatency() / node.getClockMultiplier();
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

            for (auto sourceEndpoint : sourceEndpoints)
            {
                auto sourceNode = AST::castToSkippingReferences<AST::GraphNode> (sourceEndpoint->node);

                if (sourceNode == nullptr)
                    if (auto element = AST::castToSkippingReferences<AST::GetElement> (sourceEndpoint->node))
                        sourceNode = AST::castToSkippingReferences<AST::GraphNode> (element->parent);

                for (auto& dest : c.dests)
                {
                    ptr<AST::EndpointInstance>  destEndpoint;

                    if (auto element = AST::castToSkippingReferences<AST::GetElement> (dest))
                        destEndpoint = AST::castToSkippingReferences<AST::EndpointInstance> (element->parent);
                    else
                        destEndpoint = AST::castToSkippingReferences<AST::EndpointInstance> (dest);

                    auto destNode = AST::castToSkippingReferences<AST::GraphNode> (destEndpoint->node);

                    if (destNode == nullptr)
                        if (auto element = AST::castToSkippingReferences<AST::GetElement> (destEndpoint->node))
                            destNode = AST::castToSkippingReferences<AST::GraphNode> (element->parent);

                    addConnection (c, sourceNode, destNode, sourceEndpoint, *destEndpoint);
                }
            }
        }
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

    double calculateTotalDelay()
    {
        double longest = 0;
        std::vector<const Node*> visited;

        for (auto& n : nodes)
        {
            if (n.isDirectlyConnectedToOutput)
            {
                visited.clear();
                longest = std::max (longest, n.getLongestDelayFromSource (visited));
            }
        }

        return longest;
    }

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
