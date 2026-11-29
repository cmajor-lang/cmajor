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

#include "cmajor/helpers/cmaj_PatchWebView.h"
#include "cmajor/helpers/cmaj_PatchWorker_QuickJS.h"
#include "cmajor/helpers/cmaj_PatchWorker_WebView.h"
#include "choc/audio/choc_AudioFileFormat_WAV.h"
#include "cmaj_PatchHelperUnitTests.h"

/// Tests for the javascript hosts in cmajor/helpers: the patch workers and source
/// transformers (run by both the QuickJS and the WebView worker contexts), and the
/// PatchWebView GUI. Each test loads a patch whose javascript answers requests, and
/// the conversation goes through the patch's stored state: C++ sets a "request" key,
/// which the patch sends to every view as a state_key_value message, and the script
/// answers by setting other keys, which the test then reads back.
namespace cmaj::patch_webview_tests
{

using patch_helper_tests::File;
using patch_helper_tests::runMessageLoopUntil;

//==============================================================================
/// A patch with one parameter, whose initial value can be swapped in by a source transformer.
static constexpr auto parameterPatchSource = R"(
processor Test [[ main ]]
{
    output stream float32 out;
    input event float32 gain [[ name: "Gain", min: 0, max: 1, init: INITIAL_GAIN ]];

    void main()
    {
        loop
        {
            out <- 0.0f;
            advance();
        }
    }
}
)";

static std::string createManifest (const std::string& extraProperties)
{
    return R"({
        "CmajorVersion": 1,
        "ID": "com.your_name.your_patch_ID",
        "version": "1.0",
        "name": "Test",
        "description": "Test",
        "category": "generator",
        "manufacturer": "Your Company Goes Here",
        "isInstrument": true,
        )" + extraProperties + R"(
        "source": ["Test.cmajor"]
    })";
}

/// Returns a tiny WAV file, for the tests that read audio resources
static std::string createWAVFileContent (uint32_t numFrames, double sampleRate)
{
    auto stream = std::make_shared<std::ostringstream> (std::ios::binary);

    {
        choc::audio::AudioFileProperties properties;
        properties.sampleRate = sampleRate;
        properties.numChannels = 1;
        properties.numFrames = numFrames;
        properties.bitDepth = choc::audio::BitDepth::int16;

        choc::audio::WAVAudioFileFormat<true> format;
        auto writer = format.createWriter (stream, properties);
        CMAJ_ASSERT (writer != nullptr);

        choc::buffer::ChannelArrayBuffer<float> frames (1, numFrames);
        frames.clear();
        writer->appendFrames (frames);
        writer->flush();
    }

    return stream->str();
}

static void initPatch (Patch& patch, std::string& lastStatusMessage)
{
    patch_helper_tests::initTestPatch (patch);
    patch.statusChanged = [&lastStatusMessage] (const Patch::Status& s) { lastStatusMessage = s.statusMessage; };

    Patch::PlaybackParams params;
    params.blockSize = 64;
    params.sampleRate = 48000;
    params.numInputChannels = 0;
    params.numOutputChannels = 1;
    patch.setPlaybackParams (params);
}

static Patch::LoadParams createLoadParams (const std::string& manifestExtras, std::vector<File> files,
                                           std::string_view initialGain = "0.5")
{
    files.push_back ({ "Test.cmajor", choc::text::replace (parameterPatchSource, "INITIAL_GAIN", initialGain) });
    return { patch_helper_tests::createManifestWithInMemoryFiles (createManifest (manifestExtras), files), {} };
}

static choc::value::Value getStoredState (const Patch& patch, const std::string& key)
{
    auto& state = patch.getStoredStateValues();

    if (auto i = state.find (key); i != state.end())
        return i->second;

    return {};
}

static bool waitForStoredState (const Patch& patch, const std::string& key, uint32_t timeoutMs = 10000)
{
    return runMessageLoopUntil ([&] { return ! getStoredState (patch, key).isVoid(); }, timeoutMs);
}

static float getParameterValue (const Patch& patch, std::string_view endpointID)
{
    if (auto p = patch.findParameter (EndpointID::create (endpointID)))
        return p->currentValue;

    return -1.0f;
}

/// Some machines (e.g. a Linux box without a display) can't create a WebView, so
/// the tests which need one are skipped there.
static bool canCreateWebViews()
{
   #if CHOC_LINUX
    if (std::getenv ("DISPLAY") == nullptr && std::getenv ("WAYLAND_DISPLAY") == nullptr)
        return false;
   #endif

    static bool canCreate = []
    {
        choc::ui::WebView w;
        return w.loadedOK();
    }();

    return canCreate;
}

/// Captures what's written to std::cout and std::cerr while it exists
struct CapturedConsoleOutput
{
    CapturedConsoleOutput()
        : oldOut (std::cout.rdbuf (out.rdbuf())), oldErr (std::cerr.rdbuf (err.rdbuf()))
    {}

    ~CapturedConsoleOutput()
    {
        std::cout.rdbuf (oldOut);
        std::cerr.rdbuf (oldErr);
    }

    std::ostringstream out, err;
    std::streambuf* oldOut;
    std::streambuf* oldErr;
};

//==============================================================================
enum class WorkerType { quickJS, webView };

static void enableWorker (Patch& patch, WorkerType type)
{
    if (type == WorkerType::quickJS)
        enableQuickJSPatchWorker (patch);
    else
        enableWebViewPatchWorker (patch);
}

/// This answers requests and reports what it sees, using only the PatchConnection API,
/// so the same script works in both kinds of worker. It doesn't use await, because the
/// QuickJS context never runs its job queue, so a promise's continuations wouldn't run there.
static constexpr auto respondingWorkerScript = R"(
export default function runWorker (connection)
{
    const send = (key, value) => connection.sendStoredStateValue (key, value);
    const fail = key => error => send (key, "failed: " + error);

    connection.addStoredStateValueListener (({ key, value }) =>
    {
        if (key === "request")
            send ("response", { echo: value.text, doubled: value.number * 2 });

        if (key === "throwRequest")
            throw new Error ("deliberate error handling a message");
    });

    connection.addParameterListener ("gain", value => send ("gainSeen", value));
    connection.addStatusListener (status => send ("statusSeen", status.manifest?.name ?? "none"));
    connection.requestStatusUpdate();

    // QuickJS resolves readResource with the content, but the WebView with a fetch Response
    connection.readResource ("resources/data.txt")
        .then (r => typeof r === "string" ? send ("textResource", r)
                                          : r.text().then (t => send ("textResource", t)),
               fail ("textResource"));

    connection.readResource ("resources/data.bin")
        .then (r => Array.isArray (r) ? send ("binaryResource", r)
                                      : r.arrayBuffer().then (b => send ("binaryResource", Array.from (new Uint8Array (b)))),
               fail ("binaryResource"));

    connection.readResourceAsAudioData ("resources/audio.wav")
        .then (audio => send ("audioResource", { sampleRate: audio.sampleRate, numFrames: audio.frames.length }),
               fail ("audioResource"));

    connection.readResource ("resources/missing.txt")
        .then (r => send ("missingResource", r.ok === false ? "not found" : "found"),
               () => send ("missingResource", "not found"));

    connection.sendEventOrValue ("gain", 0.25);
    send ("started", true);
}
)";

static std::vector<File> getRespondingWorkerFiles()
{
    return { { "worker.js",          respondingWorkerScript },
             { "resources/data.txt", "Hello from a resource" },
             { "resources/data.bin", std::string ("\x00\x01\x7f\x80\xff", 5) },
             { "resources/audio.wav", createWAVFileContent (100, 44100) } };
}

static void runPatchWorkerTests (choc::test::TestProgress& progress, WorkerType type)
{
    {
        CHOC_TEST (RespondsToRequests)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        enableWorker (patch, type);

        CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (R"("worker": "worker.js",)", getRespondingWorkerFiles()), true));

        if (! waitForStoredState (patch, "started"))
        {
            CHOC_FAIL ("The worker didn't start: " + lastStatus);
            return;
        }

        for (auto key : { "statusSeen", "textResource", "binaryResource", "audioResource", "missingResource", "gainSeen" })
            if (! waitForStoredState (patch, key))
                CHOC_FAIL ("No value for " + std::string (key));

        CHOC_EXPECT_EQ (getStoredState (patch, "statusSeen").toString(), std::string ("Test"));
        CHOC_EXPECT_EQ (getStoredState (patch, "textResource").toString(), std::string ("Hello from a resource"));

        {
            // the bytes of a resource that isn't UTF-8 arrive as an array of unsigned values
            std::string bytes;

            for (auto b : getStoredState (patch, "binaryResource"))
                bytes += std::to_string (b.getWithDefault<int64_t> (-1)) + " ";

            CHOC_EXPECT_EQ (bytes, std::string ("0 1 127 128 255 "));
        }

        CHOC_EXPECT_EQ (getStoredState (patch, "audioResource")["sampleRate"].getWithDefault<double> (0), 44100.0);
        CHOC_EXPECT_EQ (getStoredState (patch, "audioResource")["numFrames"].getWithDefault<int64_t> (0), int64_t (100));
        CHOC_EXPECT_EQ (getStoredState (patch, "missingResource").toString(), std::string ("not found"));

        // the worker set the parameter, and was told about the change
        CHOC_EXPECT_NEAR (getParameterValue (patch, "gain"), 0.25f, 0.0001f);
        CHOC_EXPECT_NEAR (getStoredState (patch, "gainSeen").getWithDefault<double> (0), 0.25, 0.0001);

        // a round trip from C++ to the worker and back
        patch.setStoredStateValue ("request", choc::json::create ("text", "ping", "number", 21));
        CHOC_EXPECT_TRUE (waitForStoredState (patch, "response"));
        CHOC_EXPECT_EQ (getStoredState (patch, "response")["echo"].toString(), std::string ("ping"));
        CHOC_EXPECT_EQ (getStoredState (patch, "response")["doubled"].getWithDefault<int64_t> (0), int64_t (42));

        // ...and a parameter change made from C++ reaches the worker's listener
        patch.setStoredStateValue ("gainSeen", {});

        if (auto p = patch.findParameter (EndpointID::create (std::string_view ("gain"))))
            p->setValue (0.75f, true, -1, 0);

        CHOC_EXPECT_TRUE (waitForStoredState (patch, "gainSeen"));
        CHOC_EXPECT_NEAR (getStoredState (patch, "gainSeen").getWithDefault<double> (0), 0.75, 0.0001);
    }

    {
        CHOC_TEST (ConsoleOutput)

        const auto loggingWorker = R"(
export default function runWorker (connection)
{
    console.log ("worker log message");
    console.info ("worker info message");
    console.warn ({ loggedObject: 1 });
    console.error ("worker error message");
    console.debug ("worker debug message");
    connection.sendStoredStateValue ("logged", true);
}
)";

        std::string lastStatus, out, err;
        Patch patch;
        initPatch (patch, lastStatus);
        enableWorker (patch, type);

        bool logged = false;

        {
            // NB: nothing that the test framework prints can go in here, as it would be captured too
            CapturedConsoleOutput console;
            logged = patch.loadPatch (createLoadParams (R"("worker": "worker.js",)", { { "worker.js", loggingWorker } }), true)
                       && waitForStoredState (patch, "logged");
            out = console.out.str();
            err = console.err.str();
        }

        CHOC_EXPECT_TRUE (logged);

        for (auto expected : { "worker log message", "worker info message", "loggedObject", "worker error message" })
            if (! choc::text::contains (out, expected))
                CHOC_FAIL ("Expected the output to contain " + std::string (expected) + ", but got: " + out);

        // debug messages go to stderr
        CHOC_EXPECT_TRUE (choc::text::contains (err, "worker debug message"));
        CHOC_EXPECT_FALSE (choc::text::contains (out, "worker debug message"));
    }

    // {
    //     CHOC_TEST (ErrorHandlingAMessage)

    //     std::string lastStatus;
    //     Patch patch;
    //     initPatch (patch, lastStatus);
    //     enableWorker (patch, type);

    //     CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (R"("worker": "worker.js",)", getRespondingWorkerFiles()), true));
    //     CHOC_EXPECT_TRUE (waitForStoredState (patch, "started"));

    //     // the listener throws, which should be reported as a patch error (and unloads the patch)
    //     patch.setStoredStateValue ("throwRequest", choc::value::createBool (true));
    //     CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return ! patch.isLoaded(); }));
    //     CHOC_EXPECT_TRUE (choc::text::contains (lastStatus, "Error in patch worker script"));
    //     CHOC_EXPECT_TRUE (choc::text::contains (lastStatus, "deliberate error handling a message"));
    // }

    {
        CHOC_TEST (ErrorStartingWorker)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        enableWorker (patch, type);

        const auto throwingWorker = R"(
export default function runWorker (connection)
{
    throw new Error ("deliberate worker failure");
}
)";

        CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (R"("worker": "/worker.js",)", { { "worker.js", throwingWorker } }), true));
        CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return choc::text::contains (lastStatus, "deliberate worker failure"); }));
        CHOC_EXPECT_TRUE (choc::text::contains (lastStatus, "Error in patch worker script"));
        CHOC_EXPECT_FALSE (patch.isLoaded());
    }

    {
        CHOC_TEST (ErrorImportingModule)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        enableWorker (patch, type);

        const auto badImportWorker = R"(
import { something } from "./no_such_module.js"
export default function runWorker (connection) { something (connection); }
)";

        CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (R"("worker": "worker.js",)", { { "worker.js", badImportWorker } }), true));
        CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return choc::text::contains (lastStatus, "Error in patch worker script"); }));
        CHOC_EXPECT_FALSE (patch.isLoaded());
    }

    {
        CHOC_TEST (UnloadWhileWorkerIsBusy)

        // A worker that keeps sending messages, deleted (along with its patch) while
        // its messages are in flight: nothing should arrive at the deleted objects
        const auto busyWorker = R"(
export default function runWorker (connection)
{
    let count = 0;
    setInterval (() => connection.sendStoredStateValue ("counter", ++count), 1);
    connection.addStoredStateValueListener (() => connection.sendEventOrValue ("gain", Math.random()));
}
)";

        std::string lastStatus;

        {
            Patch patch;
            initPatch (patch, lastStatus);
            enableWorker (patch, type);

            CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (R"("worker": "worker.js",)", { { "worker.js", busyWorker } }), true));
            CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return getStoredState (patch, "counter").getWithDefault<int64_t> (0) > 5; }));

            patch.unload();
            CHOC_EXPECT_FALSE (patch.isLoaded());
            runMessageLoopUntil ([] { return false; }, 50);

            // ...and load it again, then delete the patch with the worker running
            CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (R"("worker": "worker.js",)", { { "worker.js", busyWorker } }), true));
            patch.setStoredStateValue ("counter", {});
            CHOC_EXPECT_TRUE (waitForStoredState (patch, "counter"));
        }

        // let the asynchronous deletion of the worker's resources happen
        runMessageLoopUntil ([] { return false; }, 100);
    }
}

//==============================================================================
/// A transformer which replaces INITIAL_GAIN in each file, or reports an error for
/// a file containing TRANSFORM_ERROR. In a WebView it isn't given a connection, so it
/// receives messages by being the global currentView.
static constexpr auto sourceTransformerScript = R"(
export default function runTransformer()
{
    globalThis.currentView =
    {
        deliverMessageFromServer (msg)
        {
            if (msg.type !== "transformRequest")
                return;

            const { requestId, filename, contents } = msg.message;

            if (contents.includes ("TRANSFORM_ERROR"))
                cmaj_sendMessageToServer ({ type: "transformError",
                                            message: { requestId, description: "deliberate transform error in " + filename, line: 3, column: 7 } });
            else
                cmaj_sendMessageToServer ({ type: "transformResponse",
                                            message: { requestId, contents: contents.split ("INITIAL_GAIN").join ("0.75") } });
        }
    };

    cmaj_sendMessageToServer ({ type: "ready" });
}
)";

static void runSourceTransformerTests (choc::test::TestProgress& progress, WorkerType type)
{
    const auto manifestExtras = R"("sourceTransformer": "transformer.js",)";

    {
        CHOC_TEST (TransformsSource)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        enableWorker (patch, type);

        // The build waits for the transformer, which runs on the message thread, so it can't be synchronous
        CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (manifestExtras, { { "transformer.js", sourceTransformerScript } }, "INITIAL_GAIN"), false));
        CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return patch.isPlayable(); }));

        if (auto p = patch.findParameter (EndpointID::create (std::string_view ("gain"))))
        {
            CHOC_EXPECT_NEAR (p->properties.defaultValue, 0.75f, 0.0001f);
        }
        else
        {
            CHOC_FAIL ("No parameter: " + lastStatus);
        }
    }

    {
        CHOC_TEST (TransformerReportsError)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        enableWorker (patch, type);

        CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (manifestExtras, { { "transformer.js", sourceTransformerScript } },
                                                             "0.5 // TRANSFORM_ERROR"), false));

        CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return choc::text::contains (lastStatus, "deliberate transform error"); }));
        CHOC_EXPECT_TRUE (choc::text::contains (lastStatus, "Test.cmajor:3:7"));
        CHOC_EXPECT_FALSE (patch.isPlayable());
    }

    {
        CHOC_TEST (TransformerFailsToStart)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        enableWorker (patch, type);

        const auto throwingTransformer = R"(export default function runTransformer() { throw new Error ("deliberate transformer failure"); })";

        CHOC_EXPECT_TRUE (patch.loadPatch (createLoadParams (manifestExtras, { { "transformer.js", throwingTransformer } }), false));
        CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return choc::text::contains (lastStatus, "deliberate transformer failure"); }));
        CHOC_EXPECT_TRUE (choc::text::contains (lastStatus, "Error in source transformer script"));

        // let the failed build finish before the patch is deleted
        runMessageLoopUntil ([] { return false; }, 200);
        CHOC_EXPECT_FALSE (patch.isPlayable());
    }
}

//==============================================================================
/// Evaluates some javascript in a view and waits for its result
static choc::value::Value evaluateJavascript (PatchWebView& view, const std::string& script, uint32_t timeoutMs = 5000)
{
    // shared, as the callback could still arrive after a timeout
    auto result = std::make_shared<std::optional<choc::value::Value>>();

    view.getWebView().evaluateJavascript (script, [result] (const std::string&, const choc::value::ValueView& v)
    {
        *result = choc::value::Value (v);
    });

    runMessageLoopUntil ([&] { return result->has_value(); }, timeoutMs);
    return result->has_value() ? **result : choc::value::Value();
}

/// Keeps evaluating an expression until it returns a non-empty string
static std::string waitForJavascriptString (PatchWebView& view, const std::string& script, uint32_t timeoutMs = 10000)
{
    struct State
    {
        bool isEvaluating = false;
        std::string result;
    };

    // shared, as the callback could still arrive after a timeout
    auto state = std::make_shared<State>();

    // (this mustn't run a nested message loop, so it starts one evaluation at a time)
    runMessageLoopUntil ([&]
    {
        if (! state->result.empty())
            return true;

        if (! state->isEvaluating)
        {
            state->isEvaluating = view.getWebView().evaluateJavascript (script, [state] (const std::string&, const choc::value::ValueView& v)
            {
                state->isEvaluating = false;

                if (v.isString())
                    state->result = v.toString();
            });
        }

        return false;
    }, timeoutMs);

    return state->result;
}

static constexpr auto respondingViewScript = R"(
export default function createView (connection)
{
    const send = (key, value) => connection.sendStoredStateValue (key, value);

    connection.addStoredStateValueListener (({ key, value }) =>
    {
        if (key === "request")
            send ("response", { echo: value, from: "view" });
    });

    fetch (connection.getResourceAddress ("resources/data.txt"))
        .then (r => r.text())
        .then (t => send ("viewText", t));

    fetch (connection.getResourceAddress ("resources/missing.txt"))
        .then (r => send ("viewMissing", r.ok ? "found" : "not found"),
              () => send ("viewMissing", "not found"));

    connection.sendEventOrValue ("gain", 0.125);
    send ("viewCreated", Math.random());

    const element = document.createElement ("div");
    element.id = "test-view";
    return element;
}
)";

static Patch::LoadParams createViewLoadParams (const std::string& viewScript)
{
    return createLoadParams (R"("view": { "src": "view.js", "width": 300, "height": 200 },)",
                             { { "view.js", viewScript },
                               { "resources/data.txt", "Hello from a resource" } });
}

static void runPatchWebViewTests (choc::test::TestProgress& progress)
{
    {
        CHOC_TEST (ViewRespondsToRequests)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        CHOC_EXPECT_TRUE (patch.loadPatch (createViewLoadParams (respondingViewScript), true));

        PatchWebView view (patch, *patch.getManifest()->findDefaultView());

        std::set<std::string> extensionsRequested;

        view.getMIMETypeForExtension = [&] (std::string_view extension)
        {
            extensionsRequested.insert (std::string (extension));
            return extension == ".txt" ? std::string ("text/plain") : std::string();
        };

        if (! waitForStoredState (patch, "viewCreated"))
        {
            CHOC_FAIL ("The view wasn't created: " + lastStatus);
            return;
        }

        CHOC_EXPECT_TRUE (waitForStoredState (patch, "viewText"));
        CHOC_EXPECT_TRUE (waitForStoredState (patch, "viewMissing"));
        CHOC_EXPECT_EQ (getStoredState (patch, "viewText").toString(), std::string ("Hello from a resource"));
        CHOC_EXPECT_EQ (getStoredState (patch, "viewMissing").toString(), std::string ("not found"));
        CHOC_EXPECT_NEAR (getParameterValue (patch, "gain"), 0.125f, 0.0001f);
        CHOC_EXPECT_TRUE (extensionsRequested.count (".js") != 0);
        CHOC_EXPECT_TRUE (extensionsRequested.count (".txt") != 0);

        CHOC_EXPECT_EQ (evaluateJavascript (view, "document.getElementById ('test-view')?.style.width").toString(), std::string ("300px"));

        // a round trip from C++ to the view and back
        patch.setStoredStateValue ("request", choc::value::createInt32 (7));
        CHOC_EXPECT_TRUE (waitForStoredState (patch, "response"));
        CHOC_EXPECT_EQ (getStoredState (patch, "response")["echo"].getWithDefault<int64_t> (0), int64_t (7));
        CHOC_EXPECT_EQ (getStoredState (patch, "response")["from"].toString(), std::string ("view"));

        // status messages are plain text, which mustn't be parsed as HTML
        const std::string statusText = "<b>not bold</b> & \"quoted\"";
        view.setStatusMessage (statusText);
        CHOC_EXPECT_EQ (waitForJavascriptString (view, "document.getElementById ('cmaj-error-text')?.textContent ?? ''"), statusText);
        CHOC_EXPECT_TRUE (evaluateJavascript (view, "document.getElementById ('test-view') === null").getWithDefault<bool> (false));

        // reloading recreates the view, and runs the extra setup code
        view.extraSetupCode = "window.extraSetupResult = 'extra setup ran';";
        patch.setStoredStateValue ("viewCreated", {});
        view.reload();
        CHOC_EXPECT_TRUE (waitForStoredState (patch, "viewCreated"));
        CHOC_EXPECT_EQ (waitForJavascriptString (view, "window.extraSetupResult ?? ''"), std::string ("extra setup ran"));
        CHOC_EXPECT_TRUE (evaluateJavascript (view, "document.getElementById ('test-view') !== null").getWithDefault<bool> (false));
    }

    {
        CHOC_TEST (RequestInterceptor)

        std::vector<std::string> pathsRequested;

        struct ScopedInterceptorFactory
        {
            ScopedInterceptorFactory (std::function<PatchWebView::RequestInterceptor(PatchWebView&)> f)  { PatchWebView::getRequestInterceptorFactory() = std::move (f); }
            ~ScopedInterceptorFactory()   { PatchWebView::getRequestInterceptorFactory() = {}; }
        };

        ScopedInterceptorFactory factory ([&] (PatchWebView&) -> PatchWebView::RequestInterceptor
        {
            return [&] (const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource>
            {
                pathsRequested.push_back (path);

                if (path == "/view.js")
                    return choc::ui::WebView::Options::Resource (R"(
export default function createView (connection)
{
    connection.sendStoredStateValue ("intercepted", true);
    return document.createElement ("div");
})", "text/javascript");

                return {};
            };
        });

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        CHOC_EXPECT_TRUE (patch.loadPatch (createViewLoadParams (respondingViewScript), true));

        PatchWebView view (patch, *patch.getManifest()->findDefaultView());

        CHOC_EXPECT_TRUE (waitForStoredState (patch, "intercepted"));
        CHOC_EXPECT_TRUE (getStoredState (patch, "viewCreated").isVoid());
        CHOC_EXPECT_TRUE (std::find (pathsRequested.begin(), pathsRequested.end(), "/") != pathsRequested.end());
    }

    {
        CHOC_TEST (ViewThatFailsToLoad)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        CHOC_EXPECT_TRUE (patch.loadPatch (createViewLoadParams ("export default function createView() { throw new Error (\"deliberate view failure\"); }"), true));

        PatchWebView view (patch, *patch.getManifest()->findDefaultView());

        auto text = waitForJavascriptString (view, "document.getElementById ('cmaj-error-text')?.textContent ?? ''");
        CHOC_EXPECT_TRUE (choc::text::contains (text, "Error loading the view 'view.js' for 'Test'"));
        CHOC_EXPECT_TRUE (choc::text::contains (text, "deliberate view failure"));
    }

    {
        CHOC_TEST (ViewOfPatchWithBuildError)

        std::string lastStatus;
        Patch patch;
        initPatch (patch, lastStatus);
        // (the initial value given here is a syntax error)
        CHOC_EXPECT_FALSE (patch.loadPatch (createLoadParams (R"("view": { "src": "view.js" },)",
                                                              { { "view.js", respondingViewScript } }, "0.5 +"), true));

        PatchWebView view (patch, {});

        auto text = waitForJavascriptString (view, "document.getElementById ('cmaj-error-text')?.textContent ?? ''");
        CHOC_EXPECT_TRUE (choc::text::contains (text, "Error building 'Test'"));
        CHOC_EXPECT_TRUE (getStoredState (patch, "viewCreated").isVoid());
    }
}

//==============================================================================
inline void runUnitTests (choc::test::TestProgress& progress)
{
    {
        CHOC_CATEGORY (PatchWorker_QuickJS);
        runPatchWorkerTests (progress, WorkerType::quickJS);
        runSourceTransformerTests (progress, WorkerType::quickJS);
    }

    if (! canCreateWebViews())
    {
        progress.print ("WebViews aren't available, so skipping the PatchWebView and WebView worker tests");
        return;
    }

    {
        CHOC_CATEGORY (PatchWorker_WebView);
        runPatchWorkerTests (progress, WorkerType::webView);
        runSourceTransformerTests (progress, WorkerType::webView);
    }

    {
        CHOC_CATEGORY (PatchWebView);
        runPatchWebViewTests (progress);
    }
}

} // namespace cmaj::patch_webview_tests
