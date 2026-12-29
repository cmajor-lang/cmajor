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

#include "cmajor/helpers/cmaj_PluginHelpers.h"
#include "cmaj_PatchWebViewUnitTests.h"

#if CHOC_LINUX
 #include <cairo-xlib.h>
#endif

/// Tests for the functions in cmaj_PluginHelpers.h which plugins use to put their view
/// inside a window that belongs to the host.
namespace cmaj::plugin_helpers_tests
{

#if CHOC_LINUX || CHOC_OSX

/// Dispatches messages in the way that a plugin does when it's in a host
static bool runMessageLoopUntil (const std::function<bool()>& isFinished, uint32_t timeoutMilliseconds)
{
   #if CHOC_LINUX
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds (timeoutMilliseconds);

    while (! isFinished())
    {
        if (std::chrono::steady_clock::now() > deadline)
            return false;

        plugin::dispatchPendingMessages();
        std::this_thread::sleep_for (std::chrono::milliseconds (1));
    }

    return true;
   #else
    return patch_helper_tests::runMessageLoopUntil (isFinished, timeoutMilliseconds);
   #endif
}

//==============================================================================
/// The state of a view, as seen by the host whose window it's in.
struct EmbeddedViewState
{
    bool isChildOfHost = false;
    int x = 0, y = 0, width = 0, height = 0;

    bool isEmbeddedWithSize (int w, int h) const
    {
        return isChildOfHost && x == 0 && y == 0 && width == w && height == h;
    }

    std::string toString() const
    {
        return std::string (isChildOfHost ? "child, " : "not a child, ")
                + std::to_string (x) + "," + std::to_string (y) + " " + std::to_string (width) + "x" + std::to_string (height);
    }
};

#if CHOC_LINUX

/// A plain X11 window, which has its own connection to the X server, so that (as with
/// a real host) GTK knows nothing about it except for its window ID.
struct HostWindow
{
    HostWindow()
    {
        display = gdk_display_open (gdk_display_get_name (gdk_display_get_default()));
        CMAJ_ASSERT (display != nullptr);

        GdkWindowAttr attributes {};
        attributes.window_type = GDK_WINDOW_TOPLEVEL;
        attributes.wclass = GDK_INPUT_OUTPUT;
        attributes.width = 800;
        attributes.height = 600;

        window = gdk_window_new (gdk_screen_get_root_window (gdk_display_get_default_screen (display)), &attributes, 0);
        GdkRGBA black { 0, 0, 0, 1 };
        G_GNUC_BEGIN_IGNORE_DEPRECATIONS
        gdk_window_set_background_rgba (window, &black);
        G_GNUC_END_IGNORE_DEPRECATIONS
        gdk_window_show (window);
        gdk_display_sync (display);
    }

    ~HostWindow()
    {
        destroyWindow();
        gdk_display_close (display);
    }

    void destroyWindow()
    {
        if (window != nullptr)
        {
            gdk_window_destroy (window);
            gdk_display_sync (display);
            window = nullptr;
        }
    }

    void* getHandle() const
    {
        return reinterpret_cast<void*> (static_cast<uintptr_t> (gdk_x11_window_get_xid (window)));
    }

    /// This asks the X server, rather than trusting what GTK thinks the state is
    EmbeddedViewState getState (choc::ui::WebView& view) const
    {
        EmbeddedViewState state;
        auto viewWindow = gtk_widget_get_window (gtk_widget_get_toplevel (GTK_WIDGET (view.getViewHandle())));

        if (viewWindow == nullptr)
            return state;

        gdk_display_sync (gdk_display_get_default());

        if (auto w = gdk_x11_window_foreign_new_for_display (display, gdk_x11_window_get_xid (viewWindow)))
        {
            auto scale = gdk_window_get_scale_factor (w);
            state.isChildOfHost = gdk_window_get_parent (w) == window;
            gdk_window_get_geometry (w, &state.x, &state.y, &state.width, &state.height);
            state.width *= scale;
            state.height *= scale;
            g_object_unref (w);
        }

        return state;
    }

    /// Returns the 0xRRGGBB colour that's on the screen at a position in this window
    uint32_t getPixelColour (int x, int y) const
    {
        // GDK keeps a cairo surface for each window, which with cairo 1.16 can return out-of-date
        // content (or hit an assertion), so this creates a new one each time
        auto screen = cairo_xlib_surface_create (gdk_x11_display_get_xdisplay (display),
                                                 gdk_x11_window_get_xid (window),
                                                 gdk_x11_visual_get_xvisual (gdk_window_get_visual (window)),
                                                 gdk_window_get_width (window) * getScale(),
                                                 gdk_window_get_height (window) * getScale());
        auto image = cairo_image_surface_create (CAIRO_FORMAT_RGB24, 1, 1);
        auto context = cairo_create (image);
        cairo_set_source_surface (context, screen, -x, -y);
        cairo_paint (context);
        cairo_destroy (context);
        cairo_surface_destroy (screen);
        cairo_surface_flush (image);

        uint32_t colour = 0;
        std::memcpy (&colour, cairo_image_surface_get_data (image), sizeof (colour));
        cairo_surface_destroy (image);

        return colour & 0xffffff;
    }

    /// Returns true if a green view can be seen to fill exactly this area of the window
    bool isGreenAreaVisible (int width, int height) const
    {
        return getPixelColour (4, 4) == 0x00ff00
                && getPixelColour (width - 4, height - 4) == 0x00ff00
                && getPixelColour (width + 4, height - 4) == 0
                && getPixelColour (width - 4, height + 4) == 0;
    }

    /// The number of physical pixels in one of the page's CSS pixels
    int getScale() const    { return gdk_window_get_scale_factor (window); }

    GdkDisplay* display = {};
    GdkWindow* window = {};
};

#else

struct HostWindow
{
    HostWindow()
    {
        CHOC_AUTORELEASE_BEGIN
        auto frame = choc::objc::CGRect {{ 0, 0 }, { 800, 600 }};
        view = choc::objc::call<id> (choc::objc::callClass<id> ("NSView", "alloc"), "initWithFrame:", frame);
        CHOC_AUTORELEASE_END
    }

    ~HostWindow()
    {
        choc::objc::call<void> (view, "release");
    }

    void* getHandle() const     { return (void*) view; }
    int getScale() const        { return 1; }

    EmbeddedViewState getState (choc::ui::WebView& v) const
    {
        EmbeddedViewState state;
        CHOC_AUTORELEASE_BEGIN
        auto child = (id) v.getViewHandle();
        auto frame = choc::objc::call<choc::objc::CGRect> (child, "frame");
        state.isChildOfHost = choc::objc::call<id> (child, "superview") == view;
        state.x = static_cast<int> (frame.origin.x);
        state.y = static_cast<int> (frame.origin.y);
        state.width = static_cast<int> (frame.size.width);
        state.height = static_cast<int> (frame.size.height);
        CHOC_AUTORELEASE_END
        return state;
    }

    id view = {};
};

#endif

//==============================================================================
/// Waits for the view's page to be laid out to fit this size.
static void checkPageSize (choc::test::TestProgress& progress, const HostWindow& host,
                           choc::ui::WebView& view, int width, int height)
{
    struct PageSize
    {
        bool isEvaluating = false;
        std::string size, error;
    };

    // shared, as the callback could still arrive after a timeout
    auto page = std::make_shared<PageSize>();
    auto expected = std::to_string (width / host.getScale()) + "x" + std::to_string (height / host.getScale());

    auto hasExpectedSize = runMessageLoopUntil ([&]
    {
        if (! page->isEvaluating)
            page->isEvaluating = view.evaluateJavascript ("window.innerWidth + 'x' + window.innerHeight",
                                                          [page] (const std::string& error, const choc::value::ValueView& v)
                                                          {
                                                              page->isEvaluating = false;
                                                              page->error = error;
                                                              page->size = v.toString();
                                                          });

        return page->size == expected;
    }, 10000);

    if (! hasExpectedSize)
        CHOC_FAIL ("Expected a page size of " + expected + ", but got: '" + page->size + "'"
                     + (page->error.empty() ? "" : ", error: " + page->error)
                     + (page->isEvaluating ? ", still waiting for a reply" : ""));
}

/// Waits for the host to see the view with this size, and for its page to fit it.
static void checkViewSize (choc::test::TestProgress& progress, const HostWindow& host,
                           choc::ui::WebView& view, int width, int height)
{
    if (! runMessageLoopUntil ([&] { return host.getState (view).isEmbeddedWithSize (width, height); }, 5000))
        CHOC_FAIL ("Expected a size of " + std::to_string (width) + "x" + std::to_string (height)
                     + ", but the view is: " + host.getState (view).toString());

    checkPageSize (progress, host, view, width, height);
}

/// Waits until a view with a green page can be seen to fill exactly this area of the host.
static void checkGreenViewIsVisible ([[maybe_unused]] choc::test::TestProgress& progress,
                                     [[maybe_unused]] const HostWindow& host,
                                     [[maybe_unused]] int width, [[maybe_unused]] int height)
{
   #if CHOC_LINUX
    CHOC_EXPECT_TRUE (runMessageLoopUntil ([&] { return host.isGreenAreaVisible (width, height); }, 10000));
   #endif
}

static bool canEmbedWebViews()
{
   #if CHOC_LINUX
    return patch_webview_tests::canCreateWebViews() && plugin::isUsingX11Display();
   #else
    return patch_webview_tests::canCreateWebViews();
   #endif
}

static void runEmbeddedViewTests (choc::test::TestProgress& progress)
{
    {
        CHOC_TEST (AddAndResizeView)

        HostWindow host;
        choc::ui::WebView view;
        CHOC_EXPECT_TRUE (view.setHTML ("<!DOCTYPE html><html><body style='background: #00ff00'></body></html>"));
        CHOC_EXPECT_FALSE (host.getState (view).isChildOfHost);

        CHOC_EXPECT_TRUE (plugin::addChildView (host.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 300, 200));
        checkViewSize (progress, host, view, 300, 200);
        checkGreenViewIsVisible (progress, host, 300, 200);

        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 640, 480));
        checkViewSize (progress, host, view, 640, 480);
        checkGreenViewIsVisible (progress, host, 640, 480);

        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 200, 120));
        checkViewSize (progress, host, view, 200, 120);
        checkGreenViewIsVisible (progress, host, 200, 120);

        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
    }

    {
        CHOC_TEST (SetSizeBeforeAddingView)

        HostWindow host;
        choc::ui::WebView view;
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 400, 300));
        CHOC_EXPECT_TRUE (plugin::addChildView (host.getHandle(), view.getViewHandle()));
        checkViewSize (progress, host, view, 400, 300);

        // the original size mustn't stop it from getting smaller
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 200, 120));
        checkViewSize (progress, host, view, 200, 120);

        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
    }

    {
        CHOC_TEST (RemoveAndReAddView)

        HostWindow host1, host2;
        choc::ui::WebView view;

        CHOC_EXPECT_TRUE (plugin::addChildView (host1.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 300, 200));
        checkViewSize (progress, host1, view, 300, 200);

        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
        CHOC_EXPECT_FALSE (host1.getState (view).isChildOfHost);

        // it keeps its size when it's added again
        CHOC_EXPECT_TRUE (plugin::addChildView (host1.getHandle(), view.getViewHandle()));
        checkViewSize (progress, host1, view, 300, 200);
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 320, 220));
        checkViewSize (progress, host1, view, 320, 220);

        // adding it to another parent moves it there
        CHOC_EXPECT_TRUE (plugin::addChildView (host2.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 340, 240));
        checkViewSize (progress, host2, view, 340, 240);
        CHOC_EXPECT_FALSE (host1.getState (view).isChildOfHost);

        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
    }

   #if CHOC_LINUX
    {
        CHOC_TEST (InvalidParentWindow)

        HostWindow host, deletedHost, deletedHostUsedBefore;
        choc::ui::WebView view;

        auto deletedWindow = deletedHost.getHandle();
        deletedHost.destroyWindow();

        CHOC_EXPECT_FALSE (plugin::addChildView (nullptr, view.getViewHandle()));
        CHOC_EXPECT_FALSE (plugin::addChildView (deletedWindow, view.getViewHandle()));
        CHOC_EXPECT_FALSE (plugin::removeFromParentView (view.getViewHandle()));

        // GDK remembers windows that it has seen before, even after they're deleted
        deletedWindow = deletedHostUsedBefore.getHandle();
        CHOC_EXPECT_TRUE (plugin::addChildView (deletedWindow, view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
        deletedHostUsedBefore.destroyWindow();
        CHOC_EXPECT_FALSE (plugin::addChildView (deletedWindow, view.getViewHandle()));
        CHOC_EXPECT_FALSE (plugin::removeFromParentView (view.getViewHandle()));

        // ...and the view can still be used after that
        CHOC_EXPECT_TRUE (plugin::addChildView (host.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 300, 200));
        checkViewSize (progress, host, view, 300, 200);
        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
    }

    {
        CHOC_TEST (HostWindowDeletedBeforeView)

        // NB: this doesn't call getState(), as if GDK knows that the host's window has a
        // child, it'll eject it before deleting the window (see the next test)
        HostWindow host1, host2;
        choc::ui::WebView view;

        CHOC_EXPECT_TRUE (plugin::addChildView (host1.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 300, 200));
        checkPageSize (progress, host1, view, 300, 200);

        // the X server deletes a window's children along with it, so once GTK has been
        // told about that, the view has already been removed
        host1.destroyWindow();
        runMessageLoopUntil ([] { return false; }, 100);
        CHOC_EXPECT_FALSE (plugin::removeFromParentView (view.getViewHandle()));

        CHOC_EXPECT_TRUE (plugin::addChildView (host2.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 320, 220));
        checkPageSize (progress, host2, view, 320, 220);

        // this time, remove the view before GTK can find out that its window has gone
        host2.destroyWindow();
        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
        runMessageLoopUntil ([] { return false; }, 100);
    }

    {
        CHOC_TEST (HostWindowEjectsView)

        HostWindow host1, host2;
        choc::ui::WebView view;

        CHOC_EXPECT_TRUE (plugin::addChildView (host1.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 300, 200));
        checkViewSize (progress, host1, view, 300, 200);

        host1.destroyWindow();
        runMessageLoopUntil ([] { return false; }, 100);
        CHOC_EXPECT_FALSE (plugin::removeFromParentView (view.getViewHandle()));

        CHOC_EXPECT_TRUE (plugin::addChildView (host2.getHandle(), view.getViewHandle()));
        CHOC_EXPECT_TRUE (plugin::setViewSize (view.getViewHandle(), 320, 220));
        checkViewSize (progress, host2, view, 320, 220);
        CHOC_EXPECT_TRUE (plugin::removeFromParentView (view.getViewHandle()));
    }
   #endif

    // let the deleted views' asynchronous clean-up happen
    runMessageLoopUntil ([] { return false; }, 100);
}

#endif

//==============================================================================
inline void runUnitTests ([[maybe_unused]] choc::test::TestProgress& progress)
{
   #if CHOC_LINUX || CHOC_OSX
    if (! canEmbedWebViews())
    {
        progress.print ("WebViews can't be embedded here, so skipping the PluginHelpers tests");
        return;
    }

    CHOC_CATEGORY (PluginHelpers);
    runEmbeddedViewTests (progress);
   #endif
}

} // namespace cmaj::plugin_helpers_tests
