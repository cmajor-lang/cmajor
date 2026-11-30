//
//     ,ad888ba,                              88
//    d8"'    "8b
//   d8            88,dba,,adba,   ,aPP8A.A8  88
//   Y8,           88    88    88  88     88  88
//    Y8a.   .a8P  88    88    88  88,   ,88  88     (C)2024 Cmajor Software Ltd
//     '"Y888Y"'   88    88    88  '"8bbP"Y8  88     https://cmajor.dev
//                                           ,88
//                                        888P"
//
//  This file may be used under the terms of the ISC license:
//
//  Permission to use, copy, modify, and/or distribute this software for any purpose with or
//  without fee is hereby granted, provided that the above copyright notice and this permission
//  notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL
//  WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
//  AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR
//  CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
//  WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
//  CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

import { PatchConnection } from "./cmaj-patch-connection.js"


//==============================================================================
// N.B. code will be serialised to a string, so all `registerWorkletProcessor`s
// dependencies must be self contained and not capture things in the outer scope
/** @param {any} CmajorClass @param {string} workletName @param {string} hostDescription */
async function serialiseWorkletProcessorFactoryToDataURI (CmajorClass, workletName, hostDescription)
{
    const serialisedInvocation = `(${registerWorkletProcessor.toString()}) ("${workletName}", ${CmajorClass.toString()}, "${hostDescription}");`

    let reader = new FileReader();
    reader.readAsDataURL (new Blob ([serialisedInvocation], { type: "text/javascript" }));

    return await new Promise (res => { reader.onloadend = () => res (reader.result); });
}

/** @param {string} workletName @param {any} CmajorClass @param {string} hostDescription */
function registerWorkletProcessor (workletName, CmajorClass, hostDescription)
{
    /** @param {{wrapper: any, eventOutputs: any[], dispatchOutputEvent: any}} args */
    function makeConsumeOutputEvents ({ wrapper, eventOutputs, dispatchOutputEvent })
    {
        const outputEventHandlers = eventOutputs.map (({ endpointID }) =>
        {
            const readCount = wrapper[`getOutputEventCount_${endpointID}`]?.bind (wrapper);
            const reset = wrapper[`resetOutputEventCount_${endpointID}`]?.bind (wrapper);
            const readEventAtIndex = wrapper[`getOutputEvent_${endpointID}`]?.bind (wrapper);

            return () =>
            {
                const count = readCount();

                for (let i = 0; i < count; ++i)
                    dispatchOutputEvent (endpointID, readEventAtIndex (i));

                reset();
            };
        });

        return () => outputEventHandlers.forEach ((/** @param {() => void} consume */ consume) => consume() );
    }

    /** @param {Object.<string, {initialise: () => void}>} parametersMap */
    function setInitialParameterValues (parametersMap)
    {
        for (const { initialise } of Object.values (parametersMap))
            initialise();
    }

    /** @param {any} wrapper @param {any[]} endpoints @param {Object.<string, *>} initialValueOverrides */
    function makeEndpointMap (wrapper, endpoints, initialValueOverrides)
    {
        const toKey = (/** @type {{endpointType: any, endpointID: any}} */ { endpointType, endpointID }) =>
        {
            switch (endpointType)
            {
                case "event": return `sendInputEvent_${endpointID}`;
                case "value": return `setInputValue_${endpointID}`;
            }

            throw "Unhandled endpoint type";
        };

        const lookup = /** @type {Object.<string, any>} */ ({});

        for (const { endpointID, endpointType, annotation, purpose } of endpoints)
        {
            const key = toKey ({ endpointType, endpointID });
            const wrapperUpdate = wrapper[key]?.bind (wrapper);

            const snapAndConstrainValue = (/** @type {number} */ value) =>
            {
                if (annotation.step != null)
                    value = Math.round (value / annotation.step) * annotation.step;

                if (annotation.min != null && annotation.max != null)
                    value = Math.min (Math.max (value, annotation.min), annotation.max);

                return value;
            };

            const update = (/** @type {number} */ value, /** @type {number | undefined} */ rampFrames = undefined) =>
            {
                // N.B. value clamping and rampFrames from annotations not currently applied
                const entry = lookup[endpointID];
                entry.cachedValue = value;
                wrapperUpdate (value, rampFrames);
            };

            if (update)
            {
                const initialValue = initialValueOverrides[endpointID] ?? annotation?.init;

                lookup[endpointID] = {
                    snapAndConstrainValue,
                    update,
                    initialise: initialValue != null ? () => update (initialValue) : () => {},
                    purpose,
                    cachedValue: undefined,
                };
            }
        }

        return lookup;
    }

    /** @param {{wrapper: any, toEndpoints: any, wrapperMethodNamePrefix: any}} args */
    function makeStreamEndpointHandler ({ wrapper, toEndpoints, wrapperMethodNamePrefix })
    {
        const endpoints = toEndpoints (wrapper);
        if (endpoints.length === 0)
            return () => {};

        let handlers = [];
        let targetChannels = [];
        let channelCount = 0;

        for (const endpoint of endpoints)
        {
            const handleFrames = wrapper[`${wrapperMethodNamePrefix}_${endpoint.endpointID}`]?.bind (wrapper);

            if (! handleFrames)
                return () => {};

            handlers.push (handleFrames);
            targetChannels.push (channelCount);
            channelCount += endpoint.numAudioChannels;
        }

        return (/** @type {Float32Array[]} */ channels, /** @type {number} */ blockSize) =>
        {
            for (let i = 0; i < handlers.length; i++)
                handlers[i] (channels, blockSize, targetChannels[i]);
        }
    }

    /** @param {any} wrapper */
    function makeInputStreamEndpointHandler (wrapper)
    {
        return makeStreamEndpointHandler ({
            wrapper,
            toEndpoints: (/** @type {any} */ w) => w.getInputEndpoints().filter ((/** @type {{purpose: any}} */ { purpose }) => purpose === "audio in"),
            wrapperMethodNamePrefix: "setInputStreamFrames",
        });
    }

    /** @param {any} wrapper */
    function makeOutputStreamEndpointHandler (wrapper)
    {
        return makeStreamEndpointHandler ({
            wrapper,
            toEndpoints: (/** @type {any} */ w) => w.getOutputEndpoints().filter ((/** @type {{purpose: any}} */ { purpose }) => purpose === "audio out"),
            wrapperMethodNamePrefix: "getOutputFrames",
        });
    }

    /** Measures how long each block takes to process, as a proportion of the time that the
     *  block's audio lasts, and reports it with sendReport ({ level, peak, timerResolutionMs })
     *  every framesPerReport frames (0 turns it off), like the patch player's cpu_info messages.
     *
     *  level is the mean load over the frames since the last report, and peak the load of the
     *  slowest block. Some browsers (e.g. Chrome) give an AudioWorklet no `performance` object,
     *  leaving only Date.now(), which counts whole milliseconds: a block lasts only ~3 ms, but the
     *  rounding averages out over the hundreds of blocks in a report, so the level stays accurate.
     *  A single block's time can be up to 1 ms more than measured, though, so then peak is a
     *  lower bound (its measured time less the timer's resolution), and a peak over 1.0 means
     *  that a block definitely overran.
     *
     *  @param {number} sampleRate @param {(report: {level: number, peak: number, timerResolutionMs: number}) => void} sendReport
     */
    function makeCPUMonitor (sampleRate, sendReport)
    {
        const perf = /** @type {any} */ (globalThis).performance;
        const hasHighResolutionTimer = typeof perf?.now === "function";
        const now = hasHighResolutionTimer ? () => perf.now() : () => Date.now();
        const timerResolutionMs = hasHighResolutionTimer ? 0 : 1;

        let framesPerReport = 0, frames = 0, busyMs = 0, peak = 0, startTime = 0;

        return {
            get isActive()  { return framesPerReport > 0; },

            setFramesPerReport (/** @type {number} */ numFrames)
            {
                framesPerReport = Math.max (0, Math.floor (Number (numFrames) || 0));
                frames = busyMs = peak = 0;
            },

            startBlock()    { startTime = now(); },

            endBlock (/** @type {number} */ numFrames)
            {
                const elapsedMs = now() - startTime;
                const blockMs = numFrames * 1000 / sampleRate;

                busyMs += elapsedMs;
                frames += numFrames;
                peak = Math.max (peak, Math.max (0, elapsedMs - timerResolutionMs) / blockMs);

                if (frames >= framesPerReport)
                {
                    const level = busyMs / (frames * 1000 / sampleRate);
                    sendReport ({ level, peak: Math.max (peak, level), timerResolutionMs });
                    frames = busyMs = peak = 0;
                }
            }
        };
    }

    // @ts-ignore - AudioWorkletProcessor is a global in the AudioWorklet context
    const AudioWorkletProcessorBase = /** @type {any} */ (typeof AudioWorkletProcessor !== "undefined" ? AudioWorkletProcessor : class {});

    class WorkletProcessor extends AudioWorkletProcessorBase
    {
        static get parameterDescriptors()
        {
            return [];
        }

        constructor (/** @type {any} */ { processorOptions, ...options })
        {
            super (options);

            this.processImpl = undefined;
            this.consumeOutputEvents = undefined;
            /** @type {ReturnType<typeof makeCPUMonitor> | undefined} */
            this.cpuMonitor = undefined;

            const { sessionID = Date.now() & 0x7fffffff, initialValueOverrides = {} } = processorOptions;

            const wrapper = new CmajorClass();
            // @ts-ignore - sampleRate is a global in the AudioWorklet context
            this.workletSampleRate = /** @type {number} */ (typeof sampleRate !== "undefined" ? sampleRate : 44100);

            wrapper.initialise (sessionID, this.workletSampleRate)
                .then (() => this.initialisePatch (wrapper, initialValueOverrides))
                .catch ((/** @type {unknown} */ error) => { throw new Error (String (error))});
        }

        process (/** @type {Float32Array[][]} */ inputs, /** @type {Float32Array[][]} */ outputs)
        {
            const input = inputs[0];
            const output = outputs[0];
            const cpuMonitor = this.cpuMonitor?.isActive ? this.cpuMonitor : undefined;

            cpuMonitor?.startBlock();
            this.processImpl?.(input, output);
            this.consumeOutputEvents?.();
            cpuMonitor?.endBlock (128);

            return true;
        }

        sendPatchMessage (/** @type {any} */ payload)
        {
            this.port.postMessage ({ type: "patch", payload });
        }

        sendParameterValueChanged (/** @type {string} */ endpointID, /** @type {any} */ value)
        {
            this.sendPatchMessage ({
                type: "param_value",
                message: { endpointID, value }
            });
        }

        initialisePatch (/** @type {any} */ wrapper, /** @type {any} */ initialValueOverrides)
        {
            try
            {
                const inputParameters = wrapper.getInputEndpoints().filter ((/** @type {{purpose: string}} */ { purpose }) => purpose === "parameter");
                const parametersMap = makeEndpointMap (wrapper, inputParameters, initialValueOverrides);

                setInitialParameterValues (parametersMap);

                const toParameterValuesWithKey = (/** @type {string} */ endpointKey, /** @type {Object.<string, *>} */ paramsMap) =>
                {
                    const toValue = (/** @type {any} */ [endpoint, { cachedValue }]) => ({ [endpointKey]: endpoint, value: cachedValue });
                    return Object.entries (paramsMap).map (toValue);
                };

                const initialValues = toParameterValuesWithKey ("endpointID", parametersMap);
                const initialState = wrapper.getState();

                const resetState = () =>
                {
                    wrapper.restoreState (initialState);

                    // N.B. update cache used for `req_param_value` messages (we don't currently read from the wasm heap)
                    setInitialParameterValues (parametersMap);
                };

                const isNonAudioOrParameterEndpoint = (/** @type {{purpose: string}} */ { purpose }) => ! ["audio in", "parameter"].includes (purpose);
                const otherInputs = wrapper.getInputEndpoints().filter (isNonAudioOrParameterEndpoint);
                const otherInputEndpointsMap = makeEndpointMap (wrapper, otherInputs, initialValueOverrides);

                const isEvent = (/** @type {{endpointType: string}} */ { endpointType }) => endpointType === "event";
                const eventInputs = wrapper.getInputEndpoints().filter (isEvent);
                const eventOutputs = wrapper.getOutputEndpoints().filter (isEvent);

                const makeEndpointListenerMap = (/** @type {any[]} */ eventEndpoints) =>
                {
                    const listeners = /** @type {Object.<string, any[]>} */ ({});

                    for (const { endpointID } of eventEndpoints)
                        listeners[endpointID] = [];

                    return listeners;
                };

                const inputEventListeners = makeEndpointListenerMap (eventInputs);
                const outputEventListeners = makeEndpointListenerMap (eventOutputs);

                this.consumeOutputEvents = makeConsumeOutputEvents ({
                    eventOutputs,
                    wrapper,
                    dispatchOutputEvent: (/** @type {string} */ endpointID, /** @type {any} */ event) =>
                    {
                        for (const { replyType } of outputEventListeners[endpointID] ?? [])
                        {
                            this.sendPatchMessage ({
                                type: replyType,
                                message: event.event, // N.B. chucking away frame and typeIndex info for now
                            });
                        }
                    },
                });

                this.cpuMonitor = makeCPUMonitor (this.workletSampleRate, (report) => this.sendPatchMessage ({ type: "cpu_info", message: report }));

                const blockSize = 128;
                const prepareInputFrames = makeInputStreamEndpointHandler (wrapper);
                const processOutputFrames = makeOutputStreamEndpointHandler (wrapper);

                this.processImpl = (/** @type {Float32Array[]} */ input, /** @type {Float32Array[]} */ output) =>
                {
                    prepareInputFrames (input, blockSize);
                    wrapper.advance (blockSize);
                    processOutputFrames (output, blockSize);
                };

                // N.B. the message port makes things straightforward, but it allocates (when sending + receiving).
                // so, we aren't doing ourselves any favours. we probably ought to marshal raw bytes over to the gui in
                // a pre-allocated lock-free message queue (using `SharedArrayBuffer` + `Atomic`s) and transform the raw
                // messages there.
                this.port.addEventListener ("message", (/** @type {MessageEvent} */ e) =>
                {
                    if (e.data.type !== "patch")
                        return;

                    const msg = e.data.payload;

                    switch (msg.type)
                    {
                        case "req_status":
                        {
                            this.sendPatchMessage ({
                                type: "status",
                                message: {
                                    details: {
                                        inputs: wrapper.getInputEndpoints(),
                                        outputs: wrapper.getOutputEndpoints(),
                                    },
                                    sampleRate: this.workletSampleRate,
                                    host: hostDescription ? hostDescription : "WebAudio"
                                },
                            });
                            break;
                        }

                        case "req_reset":
                        {
                            resetState();
                            initialValues.forEach ((v) => this.sendParameterValueChanged (/** @type {string} */ (v["endpointID"]), v.value));
                            break;
                        }

                        case "req_param_value":
                        {
                            // N.B. keep a local cache here so that we can send the values back when requested.
                            // we could instead have accessors into the wasm heap.
                            const endpointID = msg.id;
                            const parameter = parametersMap[endpointID];
                            if (! parameter)
                                return;

                            const value = parameter.cachedValue;
                            this.sendParameterValueChanged (endpointID, value);
                            break;
                        }

                        case "send_value":
                        {
                            const endpointID = msg.id;
                            const parameter = parametersMap[endpointID];

                            if (parameter)
                            {
                                const newValue = parameter.snapAndConstrainValue (msg.value);
                                parameter.update (newValue, msg.rampFrames);

                                this.sendParameterValueChanged (endpointID, newValue);
                                return;
                            }

                            const inputEndpoint = otherInputEndpointsMap[endpointID];

                            if (inputEndpoint)
                            {
                                inputEndpoint.update (msg.value);

                                for (const { replyType } of inputEventListeners[endpointID] ?? [])
                                {
                                    this.sendPatchMessage ({
                                        type: replyType,
                                        message: inputEndpoint.cachedValue,
                                    });
                                }
                            }
                            break;
                        }

                        case "send_gesture_start": break;
                        case "send_gesture_end": break;

                        case "req_full_state":
                            this.sendPatchMessage ({
                                type: msg?.replyType,
                                message: {
                                    parameters: toParameterValuesWithKey ("name", parametersMap),
                                },
                            });
                            break;

                        case "send_full_state":
                        {
                            const { parameters = [] } = e.data.payload?.value || [];

                            for (const [endpointID, parameter] of Object.entries (parametersMap))
                            {
                                const namedNextValue = parameters.find ((/** @type {{name: string}} */ { name }) => name === endpointID);

                                if (namedNextValue)
                                    parameter.update (namedNextValue.value);
                                else
                                    parameter.initialise();

                                this.sendParameterValueChanged (endpointID, parameter.cachedValue);
                            }
                            break;
                        }

                        case "add_endpoint_listener":
                        {
                            const insertIfValidEndpoint = (/** @type {Object.<string, any[]>} */ lookup, /** @type {any} */ msg) =>
                            {
                                const endpointID = msg?.endpoint;
                                const listeners = lookup[endpointID]

                                if (! listeners)
                                    return false;

                                return listeners.push ({ replyType: msg?.replyType }) > 0;
                            };

                            if (! insertIfValidEndpoint (inputEventListeners, msg))
                                insertIfValidEndpoint (outputEventListeners, msg)

                            break;
                        }

                        case "remove_endpoint_listener":
                        {
                            const removeIfValidReplyType = (/** @type {Object.<string, any[]>} */ lookup, /** @type {any} */ msg) =>
                            {
                                const endpointID = msg?.endpoint;
                                const listeners = lookup[endpointID];

                                if (! listeners)
                                    return false;

                                const index = listeners.indexOf (msg?.replyType);

                                if (index === -1)
                                    return false;

                                return listeners.splice (index, 1).length === 1;
                            };

                            if (! removeIfValidReplyType (inputEventListeners, msg))
                                removeIfValidReplyType (outputEventListeners, msg)

                            break;
                        }

                        case "set_cpu_info_rate":
                            this.cpuMonitor?.setFramesPerReport (msg.framesPerCallback);
                            break;

                        default:
                            break;
                    }
                });

                this.port.postMessage ({ type: "initialised" });
                this.port.start();
            }
            catch (e)
            {
                this.port.postMessage (String (e));
            }
        }
    }

    // @ts-ignore - registerProcessor is a global in the AudioWorklet context
    registerProcessor (workletName, WorkletProcessor);
}

//==============================================================================
async function connectToAudioIn (/** @type {AudioContext} */ audioContext, /** @type {AudioWorkletNode} */ node)
{
    try
    {
        const input = await navigator.mediaDevices.getUserMedia ({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl:  false,
        }});

        if (! input)
            throw new Error();

        const source = audioContext.createMediaStreamSource (input);

        if (! source)
            throw new Error();

        source.connect (node);
    }
    catch (e)
    {
        console.warn (`Could not open audio input`);
    }
}

async function connectToMIDI (/** @type {AudioWorkletPatchConnection} */ connection, /** @type {string} */ midiEndpointID)
{
    try
    {
        if (! navigator.requestMIDIAccess)
            throw new Error ("Web MIDI API not supported.");

        const midiAccess = await navigator.requestMIDIAccess ({ sysex: true, software: true });

        for (const input of midiAccess.inputs.values())
        {
            input.onmidimessage = ({ data }) =>
            {
                if (data)
                    connection.sendMIDIInputEvent (midiEndpointID, data[2] | (data[1] << 8) | (data[0] << 16));
            };
        }
    }
    catch (e)
    {
        console.warn (`Could not open MIDI devices: ${e}`);
    }
}


//==============================================================================
/**  This class provides a PatchConnection that controls a Cmajor audio worklet
 *   node.
 */
export class AudioWorkletPatchConnection extends PatchConnection
{
    /** @param {PatchManifest} manifest - the patch manifest object */
    constructor (manifest)
    {
        super();

        this.manifest = manifest;
        /** @type {Record<string, any>} */
        this.cachedState = {};
        /** @type {number | undefined} */
        this.cpuFramesPerUpdate = undefined;
    }

    //==============================================================================
    /**  Initialises this connection to load and control the given Cmajor class.
     *
     *   @param {Object} parameters - the parameters to use
     *   @param {any} parameters.CmajorClass - the generated Cmajor class
     *   @param {AudioContext} parameters.audioContext - a web audio AudioContext object
     *   @param {string} parameters.workletName - the name to give the new worklet that is created
     *   @param {string} parameters.hostDescription - a description of the host that is using the patch
     *   @param {number} [parameters.sessionID] - an integer to use for the session ID, or undefined to use a default
     *   @param {Object} [parameters.initialValueOverrides] - optional initial values for parameter endpoints
     *   @param {string} [parameters.rootResourcePath] - optionally, a root to use when resolving resource paths
     */
    async initialise ({ CmajorClass,
                        audioContext,
                        workletName,
                        hostDescription,
                        sessionID,
                        initialValueOverrides,
                        rootResourcePath })
    {
        this.audioContext = audioContext;

        if (rootResourcePath)
        {
            this.rootResourcePath = rootResourcePath.toString();

            if (! this.rootResourcePath.endsWith ("/"))
                this.rootResourcePath += "/";
        }
        else
        {
            const getBaseUrl = (/** @type {URL} */ relativeURL) =>
            {
                const baseURL = relativeURL.href.substring(0, relativeURL.href.lastIndexOf('/'));
                return baseURL;
            };

            this.rootResourcePath = getBaseUrl(new URL('.', import.meta.url));

            if (! this.rootResourcePath.endsWith ("/"))
                this.rootResourcePath += "/../";
        }

        const dataURI = await serialiseWorkletProcessorFactoryToDataURI (CmajorClass, workletName, hostDescription);
        await audioContext.audioWorklet.addModule (dataURI);

        this.inputEndpoints = CmajorClass.prototype.getInputEndpoints();
        this.outputEndpoints = CmajorClass.prototype.getOutputEndpoints();

        const audioInputEndpoints  = this.inputEndpoints.filter ((/** @type {{purpose: string}} */ { purpose }) => purpose === "audio in");
        const audioOutputEndpoints = this.outputEndpoints.filter ((/** @type {{purpose: string}} */ { purpose }) => purpose === "audio out");

        let inputChannelCount = 0;
        let outputChannelCount = 0;

        audioInputEndpoints.forEach  ((/** @type {EndpointInfo} */ endpoint) => { inputChannelCount = inputChannelCount + (endpoint.numAudioChannels ?? 0); });
        audioOutputEndpoints.forEach ((/** @type {EndpointInfo} */ endpoint) => { outputChannelCount = outputChannelCount + (endpoint.numAudioChannels ?? 0); });

        const hasInput = inputChannelCount > 0;
        const hasOutput = outputChannelCount > 0;

        const node = new AudioWorkletNode (audioContext, workletName, {
            numberOfInputs: +hasInput,
            numberOfOutputs: +hasOutput,
            channelCountMode: "explicit",
            channelCount: hasInput ? inputChannelCount : undefined,
            outputChannelCount: hasOutput ? [outputChannelCount] : [],

            processorOptions:
            {
                sessionID,
                initialValueOverrides
            }
        });

        const waitUntilWorkletInitialised = async () =>
        {
            return new Promise ((/** @type {(value: void) => void} */ resolve) =>
            {
                const filterForInitialised = (/** @type {MessageEvent} */ e) =>
                {
                    if (e.data.type === "initialised")
                    {
                        node.port.removeEventListener ("message", filterForInitialised);
                        resolve();
                    }
                };

                node.port.addEventListener ("message", filterForInitialised);
            });
        };

        node.port.start();

        await waitUntilWorkletInitialised();

        this.audioNode = node;

        node.port.addEventListener ("message", e =>
        {
            if (e.data.type === "patch")
            {
                const msg = e.data.payload;

                if (msg?.type === "status")
                    msg.message = { manifest: this.manifest, ...msg.message };

                this.deliverMessageFromServer (msg)
            }
        });

        await this.startPatchWorker();
    }

    //==============================================================================
    /**  Attempts to connect this connection to the default audio and MIDI channels.
     *   This must only be called once initialise() has completed successfully.
     *
     *   @param {AudioContext} audioContext - a web audio AudioContext object
     */
    async connectDefaultAudioAndMIDI (audioContext)
    {
        if (! this.audioNode)
            throw new Error ("AudioWorkletPatchConnection.initialise() must have been successfully completed before calling connectDefaultAudioAndMIDI()");

        const getInputWithPurpose = (/** @type {string} */ purpose) =>
        {
            for (const i of this.inputEndpoints)
                if (i.purpose === purpose)
                    return i.endpointID;
        }

        const midiEndpointID = getInputWithPurpose ("midi in");

        if (midiEndpointID)
            connectToMIDI (this, midiEndpointID);

        if (getInputWithPurpose ("audio in"))
            connectToAudioIn (audioContext, this.audioNode);

        this.audioNode.connect (audioContext.destination);
    }

    //==============================================================================
    /** @override @param {*} msg */
    sendMessageToServer (msg)
    {
        this.audioNode?.port.postMessage ({ type: "patch", payload: msg });
    }

    //==============================================================================
    // CPU level monitoring methods (the same as ServerSession's):

    /** Attaches a listener function which will be sent messages containing CPU info:
     *  { level, peak, timerResolutionMs }, where level is the mean load (the proportion of the
     *  time available that processing took) since the last message, and peak the slowest block's.
     *  timerResolutionMs is non-zero when the browser gives the audio thread only a coarse timer,
     *  in which case peak is a lower bound. To remove the listener, call `removeCPUListener()`.
     *  To change the rate of these messages, pass `framesPerUpdate`, or use
     *  `setCPULevelUpdateRate()` (either way, the rate is shared by all the CPU listeners).
     *  @param {Function} listener
     *  @param {number} [framesPerUpdate]
     */
    addCPUListener (listener, framesPerUpdate)
    {
        if (framesPerUpdate !== undefined)
            this.cpuFramesPerUpdate = framesPerUpdate;

        this.addEventListener ("cpu_info", listener);
        this.updateCPULevelUpdateRate();
    }

    /** Removes a listener that was previously attached with `addCPUListener()`.
     *  @param {Function} listener
     */
    removeCPUListener (listener)                    { this.removeEventListener ("cpu_info", listener); this.updateCPULevelUpdateRate(); }

    /** Changes the frequency at which CPU level update messages are sent to listeners.
     *  @param {number} framesPerUpdate
     */
    setCPULevelUpdateRate (framesPerUpdate)         { this.cpuFramesPerUpdate = framesPerUpdate; this.updateCPULevelUpdateRate(); }

    /** @private */
    updateCPULevelUpdateRate()
    {
        const rate = this.getNumListenersForType ("cpu_info") > 0 ? (this.cpuFramesPerUpdate || 15000) : 0;
        this.sendMessageToServer ({ type: "set_cpu_info_rate", framesPerCallback: rate });
    }

    /** @override @param {string} key */
    requestStoredStateValue (key)
    {
        this.dispatchEvent ("state_key_value", { key, value: this.cachedState[key] });
    }

    /** @override @param {string} key @param {any} newValue */
    sendStoredStateValue (key, newValue)
    {
        const changed = this.cachedState[key] !== newValue;

        if (changed)
        {
            const shouldRemove = newValue == null;
            if (shouldRemove)
            {
                delete this.cachedState[key];
                return;
            }

            this.cachedState[key] = newValue;
            // N.B. notifying the client only when updating matches behaviour of the patch player
            this.dispatchEvent ("state_key_value", { key, value: newValue });
        }
    }

    /** @override @param {any} fullState */
    sendFullStoredState (fullState)
    {
        const currentStateCleared = (() =>
        {
            const out = /** @type {Record<string, any>} */ ({});
            Object.keys (this.cachedState).forEach (k => out[k] = undefined);
            return out;
        })();

        const incomingStateValues = fullState.values ?? {};
        const nextStateValues = { ...currentStateCleared, ...incomingStateValues };

        Object.entries (nextStateValues).forEach (([key, value]) => this.sendStoredStateValue (key, value));

        // N.B. worklet will handle the `parameters` part
        super.sendFullStoredState (fullState);
    }

    /** @override @param {(state: any) => void} callback */
    requestFullStoredState (callback)
    {
        // N.B. the worklet only handles the `parameters` part, so we patch the key-value state in here
        super.requestFullStoredState ((/** @type {any} */ msg) => callback ({ values: { ...this.cachedState }, ...msg }));
    }

    /** @override @param {string} path @returns {string} */
    getResourceAddress (path)
    {
        return this.rootResourcePath + path;
    }

    /** Fetches a resource file from within the patch bundle.
     *  @param {string} path - path relative to the patch bundle root
     *  @returns {Promise<Response>}
     */
    async readResource (path)
    {
        return fetch (path);
    }

    /** Fetches an audio file from the patch bundle and decodes it into raw sample data.
     *  @param {string} path - path relative to the patch bundle root
     *  @returns {Promise<{frames: number[][], sampleRate: number}>}
     */
    async readResourceAsAudioData (path)
    {
        const response = await this.readResource (path);
        const buffer = await (/** @type {AudioContext} */ (this.audioContext)).decodeAudioData (await response.arrayBuffer());

        let frames = /** @type {number[][]} */ ([]);

        for (let i = 0; i < buffer.length; ++i)
            frames.push ([]);

        for (let chan = 0; chan < buffer.numberOfChannels; ++chan)
        {
            const src = buffer.getChannelData (chan);

            for (let i = 0; i < buffer.length; ++i)
                frames[i].push (src[i]);
        }

        return { frames, sampleRate: buffer.sampleRate };
    }

    //==============================================================================
    /** @private */
    async startPatchWorker()
    {
        if (this.manifest.worker && this.manifest.worker.length > 0)
        {
            const module = await import (this.getResourceAddress (this.manifest.worker));
            module.default (this);
        }
    }
}
