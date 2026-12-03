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
function serialiseWorkletProcessorFactory (CmajorClass, workletName, hostDescription)
{
    const serialisedInvocation = `(${registerWorkletProcessor.toString()}) ("${workletName}", ${CmajorClass.toString()}, "${hostDescription}");`
    return new Blob ([serialisedInvocation], { type: "text/javascript" });
}

/** @param {Blob} blob */
async function convertBlobToDataURI (blob)
{
    let reader = new FileReader();
    reader.readAsDataURL (blob);

    return await new Promise (res => { reader.onloadend = () => res (reader.result); });
}

/** Loads the serialised worklet code from a blob: URL, falling back to a data: URI.
 *  Pages with a Content-Security-Policy often allow only one of these as a script
 *  source (e.g. Discord Activities allow blob: but not data:), so both are tried.
 *  @param {AudioContext} audioContext @param {Blob} workletCode
 */
async function addWorkletModule (audioContext, workletCode)
{
    const blobURL = URL.createObjectURL (workletCode);

    try
    {
        await audioContext.audioWorklet.addModule (blobURL);
    }
    catch (blobError)
    {
        try
        {
            await audioContext.audioWorklet.addModule (await convertBlobToDataURI (workletCode));
        }
        catch
        {
            throw blobError;
        }
    }
    finally
    {
        URL.revokeObjectURL (blobURL);
    }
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

    /** @param {any} event - a WAM event @returns {number | undefined} the packed short MIDI message, if it's a wam-midi event */
    function getShortMIDIMessageFromWamEvent (event)
    {
        if (event?.type !== "wam-midi")
            return undefined;

        const bytes = event.data?.bytes;

        if (! bytes?.length)
            return undefined;

        return (bytes[0] << 16) | ((bytes[1] ?? 0) << 8) | (bytes[2] ?? 0);
    }

    /** Connects to the processor of a Web Audio Module's ParamMgr node, which runs in this same
     *  AudioWorkletGlobalScope (the WAM SDK keeps each one in its module's scope), to take the
     *  MIDI events that the WAM is sent, and the values of its parameters, on the audio thread.
     *
     *  The ParamMgr node passes events and parameter changes on to the main thread too (the latter
     *  by polling them with a timer), but forwarding them from there means that they arrive some
     *  time later, and while an OfflineAudioContext is rendering, they don't arrive until the
     *  render has finished, as the main thread doesn't get a turn.
     *
     *  forEachEventDue() takes each event that's due in a block from the WAM processor's queue
     *  before that processor dispatches it, so that it can be applied on the right frame. Events
     *  that it misses (e.g. ones that were already late when they reached the queue) reach the
     *  handler that this attaches to the WAM processor, and are applied at the next block's start.
     *  Either way, each one is used once, whichever processor runs first in a block.
     *
     *  forEachParameterChange() gives the parameters whose values have changed, as they were at
     *  the end of the previous block (which the WAM processor's process() records, and this keeps
     *  a copy of when it calls unlock()). The previous block's are used whichever processor runs
     *  first in a block, so that the result doesn't depend on that. This relies on the WAM's
     *  parameters having the same IDs and values as the patch's (see buildParameterConfig() in the
     *  WAM wrapper), so a parameter mapping set with setParamsMapping() isn't applied.
     *
     *  @param {string} moduleId - the WAM's module ID
     *  @param {string} instanceId - the WAM's instance ID
     *  @param {any} owner - the processor that the connection is for
     *  @param {number} sampleRate
     *  @param {string[]} parameterIDs - the patch's parameters
     *  @param {() => number} getCurrentFrame - the frame at the start of the current block
     *  @returns {{ forEachEventDue: (blockStartFrame: number, numFrames: number, handleMessage: (frame: number, message: number) => void) => void,
     *              forEachParameterChange: (blockStartFrame: number, numFrames: number, handleChange: (endpointID: string, value: number) => void) => void } | undefined}
     *           the connection, or undefined if the WAM processor can't be found, or something else
     *           has already taken its event handler
     */
    function connectToWamProcessor (moduleId, instanceId, owner, sampleRate, parameterIDs, getCurrentFrame)
    {
        if (! moduleId || ! instanceId)
            return undefined;

        const webAudioModules = /** @type {any} */ (globalThis).webAudioModules;
        const wamProcessor = webAudioModules?.getModuleScope?.(moduleId)?.paramMgrProcessors?.[instanceId];

        if (! wamProcessor)
            return undefined;

        if (wamProcessor.handleEvent)
            return wamProcessor.handleEvent.cmajorOwner === owner ? wamProcessor.handleEvent.cmajorConnection : undefined;

        const eventsTaken = new WeakSet();
        /** @type {number[]} */
        const lateMessages = [];

        const handleEvent = /** @type {any} */ ((/** @type {any} */ event) =>
        {
            if (event && typeof event === "object" && ! eventsTaken.has (event))
            {
                eventsTaken.add (event);
                const message = getShortMIDIMessageFromWamEvent (event);

                if (message !== undefined)
                    lateMessages.push (message);
            }
        });

        const connection =
        {
            forEachEventDue (/** @type {number} */ blockStartFrame, /** @type {number} */ numFrames,
                             /** @type {(frame: number, message: number) => void} */ handleMessage)
            {
                for (const message of lateMessages)
                    handleMessage (0, message);

                lateMessages.length = 0;

                // (the queue is sorted by time: see ParamMgrProcessor.scheduleEvents())
                const queue = wamProcessor.eventQueue;

                if (! Array.isArray (queue))
                    return;

                for (const event of queue)
                {
                    const frame = event?.time ? Math.round (event.time * sampleRate) - blockStartFrame : 0;

                    if (frame >= numFrames)
                        break;

                    if (! event || typeof event !== "object" || eventsTaken.has (event))
                        continue;

                    eventsTaken.add (event);
                    const message = getShortMIDIMessageFromWamEvent (event);

                    if (message !== undefined)
                        handleMessage (Math.max (0, frame), message);
                }
            },

            forEachParameterChange (/** @type {number} */ blockStartFrame, /** @type {number} */ numFrames,
                                    /** @type {(endpointID: string, value: number) => void} */ handleChange)
            {
                let values = undefined;

                if (snapshots)
                {
                    const previousBlock = blockStartFrame - numFrames;
                    values = snapshots.find (s => s.frame === previousBlock)?.values;
                }
                else
                {
                    values = wamParameterIDs.map (id => wamProcessor.paramsValues[id]);
                }

                if (! values)
                    return;

                for (let i = 0; i < wamParameterIDs.length; ++i)
                {
                    const value = values[i];

                    if (value !== lastValues[i] && typeof value === "number" && ! isNaN (value))
                    {
                        lastValues[i] = value;
                        handleChange (wamParameterIDs[i], value);
                    }
                }
            }
        };

        const paramsValues = wamProcessor.paramsValues ?? {};
        const wamParameterIDs = parameterIDs.filter ((id) => typeof paramsValues[id] === "number");

        // (the values that the WAM's parameters had when this connected, so that only changes after that are passed on)
        const lastValues = new Float64Array (wamParameterIDs.map ((id) => paramsValues[id]));

        // (copies of the values at the end of the last two blocks that the WAM processor has run)
        /** @type {{ frame: number, values: Float64Array }[] | undefined} */
        let snapshots = undefined;

        if (typeof wamProcessor.unlock === "function" && wamParameterIDs.length > 0)
        {
            const s = [{ frame: -1, values: new Float64Array (wamParameterIDs.length) },
                       { frame: -1, values: new Float64Array (wamParameterIDs.length) }];
            let latest = 0;
            const unlock = wamProcessor.unlock;

            wamProcessor.unlock = function()
            {
                unlock.call (wamProcessor);

                const frame = getCurrentFrame();

                if (s[latest].frame !== frame)
                    latest ^= 1;

                s[latest].frame = frame;

                for (let i = 0; i < wamParameterIDs.length; ++i)
                    s[latest].values[i] = wamProcessor.paramsValues[wamParameterIDs[i]];
            };

            snapshots = s;
        }

        handleEvent.cmajorOwner = owner;
        handleEvent.cmajorConnection = connection;
        wamProcessor.handleEvent = handleEvent;
        return connection;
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

                /** Sends an event or value to an input that isn't a parameter, and tells its listeners
                 *  @param {string} endpointID @param {any} value @returns {boolean} false if there's no such input */
                const sendToOtherInput = (endpointID, value) =>
                {
                    const inputEndpoint = otherInputEndpointsMap[endpointID];

                    if (! inputEndpoint)
                        return false;

                    inputEndpoint.update (value);

                    for (const { replyType } of inputEventListeners[endpointID] ?? [])
                    {
                        this.sendPatchMessage ({
                            type: replyType,
                            message: inputEndpoint.cachedValue,
                        });
                    }

                    return true;
                };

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

                const renderFrames = (/** @type {Float32Array[]} */ input, /** @type {Float32Array[]} */ output,
                                      /** @type {number} */ startFrame, /** @type {number} */ numFrames) =>
                {
                    if (startFrame === 0)
                    {
                        prepareInputFrames (input, numFrames);
                        wrapper.advance (numFrames);
                        processOutputFrames (output, numFrames);
                    }
                    else
                    {
                        prepareInputFrames (input?.map ((c) => c.subarray (startFrame)), numFrames);
                        wrapper.advance (numFrames);
                        processOutputFrames (output?.map ((c) => c.subarray (startFrame)), numFrames);
                    }
                };

                /** set by a connect_wam_processor message
                 *  @type {{ connection: NonNullable<ReturnType<typeof connectToWamProcessor>>, midiInputEndpointID: string | undefined } | undefined} */
                let wamConnection = undefined;

                // @ts-ignore - currentFrame is a global in the AudioWorklet context
                const getCurrentFrame = () => /** @type {number} */ (typeof currentFrame !== "undefined" ? currentFrame : 0);

                // (the parameter changes that come from a WAM are passed on to the main thread at
                // most this often, rather than every block while one is being automated)
                const framesPerParameterNotification = Math.round (this.workletSampleRate / 50);
                /** @type {Map<string, number>} */
                const parameterChangesToNotify = new Map();
                let framesSinceParameterNotification = 0;

                const applyWamParameterChanges = (/** @type {NonNullable<ReturnType<typeof connectToWamProcessor>>} */ connection) =>
                {
                    connection.forEachParameterChange (getCurrentFrame(), blockSize, (endpointID, value) =>
                    {
                        const parameter = parametersMap[endpointID];

                        if (parameter)
                        {
                            const newValue = parameter.snapAndConstrainValue (value);
                            parameter.update (newValue);
                            parameterChangesToNotify.set (endpointID, newValue);
                        }
                    });

                    framesSinceParameterNotification += blockSize;

                    if (framesSinceParameterNotification >= framesPerParameterNotification && parameterChangesToNotify.size > 0)
                    {
                        for (const [endpointID, value] of parameterChangesToNotify)
                            this.sendParameterValueChanged (endpointID, value);

                        parameterChangesToNotify.clear();
                        framesSinceParameterNotification = 0;
                    }
                };

                this.processImpl = (/** @type {Float32Array[]} */ input, /** @type {Float32Array[]} */ output) =>
                {
                    if (! wamConnection)
                    {
                        renderFrames (input, output, 0, blockSize);
                        return;
                    }

                    const { connection, midiInputEndpointID } = wamConnection;
                    applyWamParameterChanges (connection);

                    if (! midiInputEndpointID)
                    {
                        renderFrames (input, output, 0, blockSize);
                        return;
                    }

                    // (renders up to the frame of each MIDI message that's due in this block before sending it)
                    let framesDone = 0;

                    connection.forEachEventDue (getCurrentFrame(), blockSize, (frame, message) =>
                    {
                        if (frame > framesDone)
                        {
                            renderFrames (input, output, framesDone, frame - framesDone);
                            framesDone = frame;
                        }

                        sendToOtherInput (midiInputEndpointID, { message });
                    });

                    if (framesDone < blockSize)
                        renderFrames (input, output, framesDone, blockSize - framesDone);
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

                            sendToOtherInput (endpointID, msg.value);
                            break;
                        }

                        case "send_gesture_start": break;
                        case "send_gesture_end": break;

                        case "connect_wam_processor":
                        {
                            const midiInputEndpointID = msg.midiInputEndpointID || undefined;
                            const isValidMIDIInput = ! midiInputEndpointID || midiInputEndpointID in otherInputEndpointsMap;

                            const connection = isValidMIDIInput
                                                 ? connectToWamProcessor (msg.moduleId, msg.instanceId, this, this.workletSampleRate,
                                                                          Object.keys (parametersMap), getCurrentFrame)
                                                 : undefined;

                            if (connection)
                                wamConnection = { connection, midiInputEndpointID };

                            this.sendPatchMessage ({ type: msg.replyType, message: { connected: !! connection } });
                            break;
                        }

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

                                const index = listeners.findIndex ((/** @type {{replyType: string}} */ l) => l.replyType === msg?.replyType);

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

        await addWorkletModule (audioContext, serialiseWorkletProcessorFactory (CmajorClass, workletName, hostDescription));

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
    /**  For a Web Audio Module wrapper: asks the worklet to take the MIDI and parameter values
     *   that the WAM is sent straight from the processor of the WAM's ParamMgr node, on the audio
     *   thread. The MIDI goes to the given input, on the frame that each event's time says, and
     *   the patch's parameters follow the WAM's parameters with the same IDs, at the start of each
     *   block, with the values they had at the end of the one before.
     *
     *   Otherwise, a wrapper has to listen for MIDI and parameter changes on the ParamMgr node,
     *   on the main thread, and forward them to the worklet from there, which adds latency, and
     *   doesn't work at all when an OfflineAudioContext is rendering, as the main thread's event
     *   loop doesn't get a turn until the render has finished. If this returns false, the wrapper
     *   has to do that instead.
     *
     *   This must only be called once initialise() has completed successfully, and the ParamMgr
     *   node has been created.
     *
     *   @param {Object} args
     *   @param {string} args.moduleId - the WAM's module ID
     *   @param {string} args.instanceId - the WAM's instance ID
     *   @param {string} [args.midiInputEndpointID] - the input to send the MIDI to, if there is one
     *   @param {number} [args.timeoutMilliseconds] - how long to wait for the worklet to reply
     *   @returns {Promise<boolean>} true if the worklet is now taking the MIDI and parameter values
     *                               from the WAM processor
     */
    async connectToWamProcessor ({ moduleId, instanceId, midiInputEndpointID, timeoutMilliseconds = 5000 })
    {
        const replyType = "wam_connection_response_" + (Math.floor (Math.random() * 100000000)).toString();

        return new Promise ((/** @type {(connected: boolean) => void} */ resolve) =>
        {
            const finish = (/** @type {boolean} */ connected) =>
            {
                clearTimeout (timeout);
                this.removeEventListener (replyType, listener);
                resolve (connected);
            };

            const listener = (/** @type {any} */ message) => finish (message?.connected === true);
            const timeout = setTimeout (() => finish (false), timeoutMilliseconds);

            this.addEventListener (replyType, listener);
            this.sendMessageToServer ({ type: "connect_wam_processor", moduleId, instanceId, midiInputEndpointID, replyType });
        });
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
        return this.rootResourcePath + (path.startsWith ("/") ? path.substr (1) : path);
    }

    /** Fetches a resource file from within the patch bundle.
     *  @param {string} path - path relative to the patch bundle root
     *  @returns {Promise<Response>}
     */
    async readResource (path)
    {
        return fetch (this.getResourceAddress (path));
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
