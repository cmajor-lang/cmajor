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

#include "../../../../modules/playback/include/cmaj_PatchWindow.h"
#include "choc/audio/io/choc_RenderingAudioMIDIPlayer.h"
#include "cmaj_PatchWebViewUnitTests.h"

/// Tests for cmaj::PatchWindow, the desktop window which the `cmaj play` command
/// shows a patch in. Its window and view are private, so the tests watch it from
/// outside: PatchWebView's request interceptor factory hands them each view that
/// the window creates, the view's javascript talks back through the patch's stored
/// state, and a rendering audio player shows whether the patch is being played.
namespace cmaj::patch_window_tests
{

using patch_helper_tests::runMessageLoopUntil;
using patch_webview_tests::getStoredState;
using patch_webview_tests::waitForStoredState;
using patch_webview_tests::waitForJavascriptString;

//==============================================================================
/// A patch which outputs the value of its "level" parameter.
static constexpr auto levelPatchSource = R"(
processor Test [[ main ]]
{
    output stream float32 out;
    input value float32 level [[ name: "Level", min: 0, max: 1, init: 0.25 ]];

    void main()
    {
        loop
        {
            out <- level;
            advance();
        }
    }
}
)";

/// A view which reports that it was created, and echoes back any request it's sent.
static constexpr auto echoingViewScript = R"(
export default function createView (connection)
{
    connection.addStoredStateValueListener (({ key, value }) =>
    {
        if (key === "request")
            connection.sendStoredStateValue ("response", value);
    });

    connection.sendStoredStateValue ("viewCreated", Math.random());
    return document.createElement ("div");
}
)";

static std::string createManifest (const std::string& extraProperties)
{
    return R"({
        "CmajorVersion": 1,
        "ID": "com.your_name.your_patch_ID",
        "version": "1.0",
        "name": "WindowTest",
        "description": "Test",
        "category": "generator",
        "manufacturer": "Your Company Goes Here",
        "isInstrument": true,
        )" + extraProperties + R"(
        "source": ["Test.cmajor"]
    })";
}

static Patch::LoadParams createLoadParams (const std::string& manifestExtras,
                                           const std::string& cmajorSource = levelPatchSource)
{
    return { patch_helper_tests::createManifestWithInMemoryFiles (createManifest (manifestExtras),
                                                                  { { "Test.cmajor", cmajorSource },
                                                                    { "view.js", echoingViewScript } }),
             {} };
}

static Patch::LoadParams createLoadParamsWithView (int width, int height, bool resizable = true)
{
    return createLoadParams (R"("view": { "src": "view.js", "width": )" + std::to_string (width)
                               + R"(, "height": )" + std::to_string (height)
                               + R"(, "resizable": )" + (resizable ? "true" : "false") + " },");
}

//==============================================================================
/// A fake audio device, which renders on a background thread while it has callbacks
/// attached, and keeps the last sample it rendered.
struct TestAudioPlayer  : public choc::audio::io::RenderingAudioMIDIPlayer
{
    TestAudioPlayer()
        : RenderingAudioMIDIPlayer (getOptions(),
                                    [] (auto&&...)
                                    {
                                        // (roughly real-time, so that it doesn't hog a CPU)
                                        std::this_thread::sleep_for (std::chrono::milliseconds (2));
                                        return true;
                                    },
                                    [this] (choc::buffer::ChannelArrayView<const float> output)
                                    {
                                        lastSample = output.getSample (0, output.getNumFrames() - 1);
                                        ++numBlocksRendered;
                                        return true;
                                    })
    {}

    static choc::audio::io::AudioDeviceOptions getOptions()
    {
        choc::audio::io::AudioDeviceOptions options;
        options.sampleRate = 44100;
        options.blockSize = 256;
        options.inputChannelCount = 0;
        options.outputChannelCount = 1;
        return options;
    }

    size_t getNumCallbacks()
    {
        const std::scoped_lock lock (callbackLock);
        return callbacks.size();
    }

    /// Waits until some new blocks have been rendered, and returns the last sample
    float waitForNextOutput()
    {
        auto target = numBlocksRendered.load() + 2;
        runMessageLoopUntil ([&] { return numBlocksRendered.load() >= target; }, 5000);
        return lastSample.load();
    }

    std::atomic<float> lastSample { -1.0f };
    std::atomic<uint32_t> numBlocksRendered { 0 };
};

//==============================================================================
/// While this exists, it keeps a note of every PatchWebView that gets created.
struct CreatedViewTracker
{
    CreatedViewTracker()
    {
        PatchWebView::getRequestInterceptorFactory() = [this] (PatchWebView& v) -> PatchWebView::RequestInterceptor
        {
            latestView = std::addressof (v);
            ++numViewsCreated;
            return {};
        };
    }

    ~CreatedViewTracker()
    {
        PatchWebView::getRequestInterceptorFactory() = {};
    }

    /// NB: this isn't cleared when the view is deleted, so only use it while the window's open
    PatchWebView* latestView = nullptr;
    int numViewsCreated = 0;
};

/// A PatchWindow playing to a TestAudioPlayer
struct TestWindow
{
    TestWindow()
    {
        window->player.onStatusChange = [this] (const Patch::Status& s) { lastStatus = s.statusMessage; };
        window->player.setAudioMIDIPlayer (audioPlayer);
    }

    bool load (const Patch::LoadParams& params)
    {
        return window->player.patch.loadPatch (params, true);
    }

    bool waitUntilPlaying()
    {
        return runMessageLoopUntil ([this] { return window->player.isPlaying(); }, 5000);
    }

    Patch& getPatch()     { return window->player.patch; }

    /// Waits for the view's javascript to report that it's been created
    bool waitForNewView()
    {
        return waitForStoredState (getPatch(), "viewCreated");
    }

    void clearStoredState (const std::string& key)
    {
        getPatch().setStoredStateValue (key, {});
    }

    /// Does a round trip through the view's javascript
    bool viewEchoes (int value, uint32_t timeoutMs = 10000)
    {
        clearStoredState ("response");
        getPatch().setStoredStateValue ("request", choc::value::createInt32 (value));

        return waitForStoredState (getPatch(), "response", timeoutMs)
                && getStoredState (getPatch(), "response").getWithDefault<int32_t> (-1) == value;
    }

    std::string lastStatus;
    std::shared_ptr<TestAudioPlayer> audioPlayer = std::make_shared<TestAudioPlayer>();
    CreatedViewTracker views;
    std::unique_ptr<PatchWindow> window = std::make_unique<PatchWindow> (choc::value::Value(), BuildSettings());
};

/// The size of the page in a view, as "WxH"
static std::string getViewPageSize (PatchWebView& view, const std::string& expected)
{
    // (keeps asking until it matches, as the window may not have been laid out yet)
    auto size = waitForJavascriptString (view, "(window.innerWidth + 'x' + window.innerHeight) === '"
                                                 + expected + "' ? '" + expected + "' : ''", 3000);

    if (size.empty())
        size = waitForJavascriptString (view, "window.innerWidth + 'x' + window.innerHeight", 3000);

    return size;
}

/// Window sizes depend on the platform's idea of a window's frame and scale, so the
/// sizes are only checked on macOS, where a window's bounds are its content area.
static void checkViewPageSize ([[maybe_unused]] choc::test::TestProgress& progress,
                               [[maybe_unused]] PatchWebView& view,
                               [[maybe_unused]] const std::string& expected)
{
   #if CHOC_OSX
    CHOC_EXPECT_EQ (getViewPageSize (view, expected), expected);
   #endif
}

/// Runs the message loop until the window's windowClosed() callback stops it, as it
/// would if the user closed the window. Returns false if it didn't stop.
static bool runLoopUntilWindowClosed (PatchWindow& window)
{
    bool timedOut = false;

    choc::messageloop::Timer fallback (10000, [&]
    {
        timedOut = true;
        choc::messageloop::stop();
        return false;
    });

    choc::messageloop::postMessage ([&] { window.windowClosed(); });
    choc::messageloop::run();
    return ! timedOut;
}

//==============================================================================
static void testOpensWhenPatchIsPlayable (choc::test::TestProgress& progress)
{
    CHOC_TEST (OpensWhenPatchIsPlayable)

    TestWindow t;
    CHOC_EXPECT_TRUE (t.load (createLoadParamsWithView (300, 200)));

    // nothing happens until the message loop runs
    CHOC_EXPECT_FALSE (t.window->player.isPlaying());
    CHOC_EXPECT_EQ (t.views.numViewsCreated, 0);
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (0));

    if (! t.waitUntilPlaying())
    {
        CHOC_FAIL ("The window didn't start playback: " + t.lastStatus);
        return;
    }

    CHOC_EXPECT_EQ (t.views.numViewsCreated, 1);

    if (t.views.latestView == nullptr)
    {
        CHOC_FAIL ("No view was created");
        return;
    }

    auto& view = *t.views.latestView;
    CHOC_EXPECT_TRUE (view.isActive());
    CHOC_EXPECT_EQ (view.width, uint32_t (300));
    CHOC_EXPECT_EQ (view.height, uint32_t (200));

    CHOC_EXPECT_TRUE (t.waitForNewView());
    CHOC_EXPECT_TRUE (t.viewEchoes (1));
    checkViewPageSize (progress, view, "300x200");

    // the patch is playing to the audio device
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (1));
    CHOC_EXPECT_NEAR (t.audioPlayer->waitForNextOutput(), 0.25f, 0.0001f);

    // ...and hears parameter changes
    if (auto p = t.getPatch().findParameter (EndpointID::create (std::string_view ("level"))))
        p->setValue (0.75f, true, -1, 0);

    CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return std::abs (t.audioPlayer->lastSample.load() - 0.75f) < 0.0001f; }, 5000));

    // deleting the window detaches it from the audio device
    t.window.reset();
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (0));
}

static void testWaitsForAPlayablePatch (choc::test::TestProgress& progress)
{
    CHOC_TEST (WaitsForAPlayablePatch)

    TestWindow t;

    // (the initial value is a syntax error)
    CHOC_EXPECT_FALSE (t.load (createLoadParams (R"("view": { "src": "view.js" },)",
                                                 choc::text::replace (levelPatchSource, "init: 0.25", "init: 0.25 +"))));

    runMessageLoopUntil ([] { return false; }, 300);
    CHOC_EXPECT_FALSE (t.window->player.isPlaying());
    CHOC_EXPECT_EQ (t.views.numViewsCreated, 0);
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (0));

    // once the patch is fixed, the window opens
    CHOC_EXPECT_TRUE (t.load (createLoadParamsWithView (300, 200)));
    CHOC_EXPECT_TRUE (t.waitUntilPlaying());
    CHOC_EXPECT_EQ (t.views.numViewsCreated, 1);
    CHOC_EXPECT_TRUE (t.waitForNewView());
    CHOC_EXPECT_TRUE (t.viewEchoes (2));
}

static void testUnloadAndReload (choc::test::TestProgress& progress)
{
    CHOC_TEST (UnloadAndReload)

    TestWindow t;
    CHOC_EXPECT_TRUE (t.load (createLoadParamsWithView (300, 200)));

    if (! (t.waitUntilPlaying() && t.waitForNewView() && t.views.latestView != nullptr))
    {
        CHOC_FAIL ("The window didn't open: " + t.lastStatus);
        return;
    }

    auto& view = *t.views.latestView;

    // unloading the patch deactivates the view, but keeps the window open
    t.getPatch().unload();
    CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return ! view.isActive(); }, 5000));
    runMessageLoopUntil ([] { return false; }, 200);
    CHOC_EXPECT_FALSE (view.isActive());
    CHOC_EXPECT_TRUE (t.window->player.isPlaying());
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (0));

    // reloading it (with a different view size) re-activates and reloads the same view...
    t.clearStoredState ("viewCreated");
    CHOC_EXPECT_TRUE (t.load (createLoadParamsWithView (400, 250, false)));
    CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return view.isActive(); }, 5000));
    CHOC_EXPECT_TRUE (t.waitForNewView());
    CHOC_EXPECT_TRUE (t.viewEchoes (3));
    CHOC_EXPECT_EQ (t.views.numViewsCreated, 1);

    // ...updated from the new manifest, though the window's only sized when it opens
    CHOC_EXPECT_EQ (view.width, uint32_t (400));
    CHOC_EXPECT_EQ (view.height, uint32_t (250));
    CHOC_EXPECT_FALSE (view.resizable);
    checkViewPageSize (progress, view, "300x200");

    // ...and playback carries on
    CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return t.audioPlayer->getNumCallbacks() == 1; }, 5000));
    CHOC_EXPECT_NEAR (t.audioPlayer->waitForNextOutput(), 0.25f, 0.0001f);
}

static void testCloseAndReopen (choc::test::TestProgress& progress)
{
    CHOC_TEST (CloseAndReopen)

    TestWindow t;
    CHOC_EXPECT_TRUE (t.load (createLoadParamsWithView (300, 200)));

    if (! (t.waitUntilPlaying() && t.waitForNewView()))
    {
        CHOC_FAIL ("The window didn't open: " + t.lastStatus);
        return;
    }

    // with the window closed, there's no view to answer, but the patch still plays
    t.window->closeWindow();
    CHOC_EXPECT_FALSE (t.viewEchoes (4, 500));
    CHOC_EXPECT_TRUE (t.window->player.isPlaying());
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (1));

    // reopening it creates a new view, sized from the manifest again
    t.clearStoredState ("viewCreated");
    t.window->openWindow();
    CHOC_EXPECT_EQ (t.views.numViewsCreated, 2);
    CHOC_EXPECT_TRUE (t.waitForNewView());
    CHOC_EXPECT_TRUE (t.viewEchoes (5));

    if (t.views.latestView != nullptr)
    {
        CHOC_EXPECT_TRUE (t.views.latestView->isActive());
        checkViewPageSize (progress, *t.views.latestView, "300x200");
    }

    // closing it twice is harmless
    t.window->closeWindow();
    t.window->closeWindow();
}

static void testGenericViewForPatchWithoutGUI (choc::test::TestProgress& progress)
{
    CHOC_TEST (GenericViewForPatchWithoutGUI)

    TestWindow t;
    CHOC_EXPECT_TRUE (t.load (createLoadParams ({})));

    if (! t.waitUntilPlaying() || t.views.latestView == nullptr)
    {
        CHOC_FAIL ("The window didn't open: " + t.lastStatus);
        return;
    }

    // (a view with no size gets the default of 600x400)
    auto& view = *t.views.latestView;
    CHOC_EXPECT_TRUE (view.isActive());
    CHOC_EXPECT_EQ (view.width, uint32_t (600));
    CHOC_EXPECT_EQ (view.height, uint32_t (400));
    CHOC_EXPECT_TRUE (view.resizable);
    checkViewPageSize (progress, view, "600x400");

    // the generic view has no javascript of ours, so it won't answer
    CHOC_EXPECT_FALSE (t.viewEchoes (6, 500));
}

static void testWindowClosedStopsMessageLoopAndAudio (choc::test::TestProgress& progress)
{
    CHOC_TEST (WindowClosedStopsMessageLoopAndAudio)

    TestWindow t;
    CHOC_EXPECT_TRUE (t.load (createLoadParamsWithView (300, 200)));

    if (! t.waitUntilPlaying())
    {
        CHOC_FAIL ("The window didn't open: " + t.lastStatus);
        return;
    }

    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (1));

    // this is what happens when the user closes the window
    CHOC_EXPECT_TRUE (runLoopUntilWindowClosed (*t.window));
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (0));

    // the patch is still loaded, but with no device it can't be attached to one again
    CHOC_EXPECT_TRUE (t.getPatch().isPlayable());
    t.window->player.startPlayback();
    CHOC_EXPECT_EQ (t.audioPlayer->getNumCallbacks(), size_t (0));
}

//==============================================================================
static void runPatchWindowTests (choc::test::TestProgress& progress)
{
    testOpensWhenPatchIsPlayable (progress);
    testWaitsForAPlayablePatch (progress);
    testUnloadAndReload (progress);
    testCloseAndReopen (progress);
    testGenericViewForPatchWithoutGUI (progress);
    testWindowClosedStopsMessageLoopAndAudio (progress);

    // let the deleted views' asynchronous clean-up happen
    runMessageLoopUntil ([] { return false; }, 100);
}

//==============================================================================
inline void runUnitTests (choc::test::TestProgress& progress)
{
    if (! patch_webview_tests::canCreateWebViews())
    {
        progress.print ("WebViews aren't available, so skipping the PatchWindow tests");
        return;
    }

    CHOC_CATEGORY (PatchWindow);
    runPatchWindowTests (progress);
}

} // namespace cmaj::patch_window_tests
