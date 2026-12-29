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

#include "cmaj_CLAPPluginUnitTests.h"
#include "cmaj_PluginHelpersUnitTests.h"

/// Tests for the CLAP plugin's GUI, shown in a window that belongs to a fake host.
namespace cmaj::plugin::clap::gui_test
{

#if CHOC_LINUX || CHOC_OSX

using plugin_helpers_tests::HostWindow;

#if CHOC_LINUX
static constexpr auto nativeWindowAPI = CLAP_WINDOW_API_X11;
#else
static constexpr auto nativeWindowAPI = CLAP_WINDOW_API_COCOA;
#endif

//==============================================================================
static constexpr auto patchManifest = R"({
    "CmajorVersion": 1,
    "ID": "com.your-name.your-patch-id",
    "version": "1.0",
    "name": "Test",
    "description": "Test",
    "category": "generator",
    "manufacturer": "Your Company Goes Here",
    "isInstrument": false,
    "source": ["test.cmajor"],
    "view": { "src": "view.js", "width": 300, "height": 200, "resizable": true }
})";

static constexpr auto patchSource = R"(
processor Test [[ main ]]
{
    output stream float out;
    input value float gain [[ name: "Gain", min: 0, max: 1, init: 0.5 ]];
    void main() { loop { out <- gain; advance(); } }
}
)";

/// This turns the whole page green (as a view needn't fill it when it's resized), and responds
/// to the gain being set to 1 by changing it to 0.25
static constexpr auto patchView = R"(
export default function createView (connection)
{
    connection.addParameterListener ("gain", value =>
    {
        if (value === 1)
            connection.sendEventOrValue ("gain", 0.25);
    });

    connection.requestParameterValue ("gain");

    document.documentElement.style.background = "#00ff00";
    document.body.style.background = "#00ff00";
    return document.createElement ("div");
}
)";

//==============================================================================
struct TestPlugin
{
    TestPlugin (bool hostSupportsTimers)
        : host ({ 0, {}, hostSupportsTimers }),
          plugin (clap::create (descriptor, host, "test.cmajorpatch",
                                test::createJITEnvironmentWithInMemoryFileSystem ({ { "test.cmajorpatch", patchManifest },
                                                                                    { "test.cmajor", patchSource },
                                                                                    { "view.js", patchView } })))
    {
        host.data.plugin = plugin.get();
        initialised = plugin->init (plugin.get());
        gui = test::getExtension<clap_plugin_gui_t> (plugin.get(), CLAP_EXT_GUI);
        params = test::getExtension<clap_plugin_params_t> (plugin.get(), CLAP_EXT_PARAMS);
    }

    /// Does what a host's main thread does. On Linux, that means calling the plugin's timers,
    /// but not running a GLib message loop, as most hosts don't have one.
    bool runHostUntil (const std::function<bool()>& isFinished, uint32_t timeoutMilliseconds = 10000)
    {
       #if CHOC_LINUX
        auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds (timeoutMilliseconds);

        while (! isFinished())
        {
            if (std::chrono::steady_clock::now() > deadline)
                return false;

            if (auto timerSupport = test::getExtension<clap_plugin_timer_support_t> (plugin.get(), CLAP_EXT_TIMER_SUPPORT))
                for (auto timerID : std::vector<clap_id> (host.data.activeTimers))
                    timerSupport->on_timer (plugin.get(), timerID);

            std::this_thread::sleep_for (std::chrono::milliseconds (5));
        }

        return true;
       #else
        return patch_helper_tests::runMessageLoopUntil (isFinished, timeoutMilliseconds);
       #endif
    }

    bool setParent (const HostWindow& window)
    {
        clap_window_t w {};
        w.api = nativeWindowAPI;

       #if CHOC_LINUX
        w.x11 = static_cast<clap_xwnd> (reinterpret_cast<uintptr_t> (window.getHandle()));
       #else
        w.cocoa = window.getHandle();
       #endif

        return gui->set_parent (plugin.get(), std::addressof (w));
    }

    double getGain()
    {
        clap_param_info_t info {};
        double value = -1;

        if (params->get_info (plugin.get(), 0, std::addressof (info)))
            params->get_value (plugin.get(), info.id, std::addressof (value));

        return value;
    }

    void setGain (float value)
    {
        clap_param_info_t info {};
        params->get_info (plugin.get(), 0, std::addressof (info));

        std::vector<clap_event_param_value_t> events { test::makeParameterEvent (0, info.id, value) };
        auto eventQueue = test::toInputEventQueue (events);
        params->flush (plugin.get(), std::addressof (eventQueue), std::addressof (test::getDiscardingOutputEventQueue()));
    }

    clap_plugin_descriptor_t descriptor {};
    test::StubHost host;
    PluginPtr plugin;
    bool initialised = false;
    const clap_plugin_gui_t* gui = {};
    const clap_plugin_params_t* params = {};
};

//==============================================================================
/// Waits until the green page can be seen to fill exactly this area of the host's window.
static void checkViewIsVisible ([[maybe_unused]] choc::test::TestProgress& progress, [[maybe_unused]] TestPlugin& p,
                                [[maybe_unused]] const HostWindow& window, [[maybe_unused]] int width, [[maybe_unused]] int height)
{
   #if CHOC_LINUX
    CHOC_EXPECT_TRUE (p.runHostUntil ([&] { return window.isGreenAreaVisible (width, height); }));
   #endif
}

static void runGUITests (choc::test::TestProgress& progress)
{
    {
        CHOC_TEST (SupportedWindowAPIs)

        TestPlugin p (true);
        CHOC_EXPECT_TRUE (p.initialised);
        CHOC_EXPECT_TRUE (p.gui->is_api_supported (p.plugin.get(), nativeWindowAPI, false));
        CHOC_EXPECT_FALSE (p.gui->is_api_supported (p.plugin.get(), nativeWindowAPI, true));
        CHOC_EXPECT_FALSE (p.gui->is_api_supported (p.plugin.get(), CLAP_WINDOW_API_WIN32, false));
        CHOC_EXPECT_FALSE (p.gui->is_api_supported (p.plugin.get(), CLAP_WINDOW_API_WAYLAND, false));

        const char* api = nullptr;
        bool isFloating = true;
        CHOC_EXPECT_TRUE (p.gui->get_preferred_api (p.plugin.get(), std::addressof (api), std::addressof (isFloating)));
        CHOC_EXPECT_EQ (std::string (api), std::string (nativeWindowAPI));
        CHOC_EXPECT_FALSE (isFloating);
    }

   #if CHOC_LINUX
    {
        CHOC_TEST (HostTimer)

        // without a timer the GUI couldn't work, so it isn't offered
        TestPlugin withoutTimers (false);
        CHOC_EXPECT_TRUE (withoutTimers.initialised);
        CHOC_EXPECT_FALSE (withoutTimers.gui->is_api_supported (withoutTimers.plugin.get(), nativeWindowAPI, false));

        TestPlugin p (true);
        CHOC_EXPECT_EQ (p.host.data.activeTimers.size(), size_t (1));
        p.plugin.reset();
        CHOC_EXPECT_TRUE (p.host.data.activeTimers.empty());
    }
   #endif

    {
        CHOC_TEST (ShowAndResizeGUI)

        TestPlugin p (true);
        auto plugin = p.plugin.get();
        test::ScopedActivator activator (*plugin, 44100, 32, 512);
        CHOC_EXPECT_TRUE (activator.activated);

        // (the second time checks that it can be re-opened)
        for (int i = 0; i < 2; ++i)
        {
            HostWindow window;
            uint32_t width = 0, height = 0;

            CHOC_EXPECT_TRUE (p.gui->create (plugin, nativeWindowAPI, false));
            CHOC_EXPECT_TRUE (p.gui->get_size (plugin, std::addressof (width), std::addressof (height)));
            CHOC_EXPECT_EQ (width, 300u);
            CHOC_EXPECT_EQ (height, 200u);
            CHOC_EXPECT_TRUE (p.setParent (window));
            CHOC_EXPECT_TRUE (p.gui->show (plugin));
            checkViewIsVisible (progress, p, window, 300, 200);

            CHOC_EXPECT_TRUE (p.gui->set_size (plugin, 400, 260));
            checkViewIsVisible (progress, p, window, 400, 260);

            // the view hears about a change that the host makes, and its response gets back to the plugin.
            // (it may not have finished loading, so this keeps making the change until it does)
            int numChecks = 0;

            CHOC_EXPECT_TRUE (p.runHostUntil ([&]
            {
                if (std::abs (p.getGain() - 0.25) < 0.0001)
                    return true;

                if (++numChecks % 50 == 0)
                {
                    p.setGain (0.5f);
                    p.setGain (1.0f);
                }

                return false;
            }));

            p.setGain (0.5f);
            p.gui->destroy (plugin);
        }
    }
}

#endif

//==============================================================================
inline void runUnitTests ([[maybe_unused]] choc::test::TestProgress& progress)
{
   #if CHOC_LINUX || CHOC_OSX
    if (! plugin_helpers_tests::canEmbedWebViews())
    {
        progress.print ("WebViews can't be embedded here, so skipping the CLAP GUI tests");
        return;
    }

    CHOC_CATEGORY (CLAPGUI);
    runGUITests (progress);
   #endif
}

} // namespace cmaj::plugin::clap::gui_test
