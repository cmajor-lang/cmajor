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

#include "cmaj_Patch.h"
#include "cmaj_GeneratedCppEngine.h"

#if CMAJ_USE_QUICKJS_WORKER
 #include "cmaj_PatchWorker_QuickJS.h"
#else
 #include "cmaj_PatchWorker_WebView.h"
#endif

#include <algorithm>
#include <filesystem>
#include <functional>
#include <istream>
#include <memory>
#include <optional>

#if CHOC_LINUX
 #include "choc/platform/choc_DisableAllWarnings.h"
 #include <gtk/gtk.h>
 #include <gtk/gtkx.h>
 #include "choc/platform/choc_ReenableAllWarnings.h"

 #undef KeyPress
 #undef Status
#endif

namespace cmaj::plugin
{

//==============================================================================
struct Environment
{
    enum class EngineType
    {
        AOT,
        JIT
    };

    struct VirtualFileSystem
    {
        std::function<std::unique_ptr<std::istream>(const std::filesystem::path&)> createFileReader;
        std::function<std::filesystem::path(const std::filesystem::path&)> getFullPathForFile;
        std::function<std::filesystem::file_time_type(const std::filesystem::path&)> getFileModificationTime;
        std::function<bool(const std::filesystem::path&)> fileExists;
    };

    EngineType engineType;
    std::function<cmaj::Engine()> createEngine;
    std::optional<VirtualFileSystem> vfs; // will default to OS filesystem

    PatchManifest makePatchManifest (const std::filesystem::path& path) const
    {
        try
        {
            PatchManifest manifest;
            manifest.needsToBuildSource = engineType == EngineType::JIT;

            if (vfs)
            {
                manifest.initialiseWithVirtualFile (path.generic_string(),
                                                    vfs->createFileReader,
                                                    [getFullPath = vfs->getFullPathForFile] (const auto& p) { return getFullPath (p).string(); },
                                                    vfs->getFileModificationTime,
                                                    vfs->fileExists);
            }
            else
            {
                manifest.initialiseWithFile (path);
            }

            return manifest;
        }
        catch (...) {}

        return {};
    }

    void initialisePatch (cmaj::Patch& patch) const
    {
        patch.createEngine = createEngine;
        patch.stopPlayback = [] {};
        patch.startPlayback = [] {};
        patch.patchChanged = [] {};
        patch.statusChanged = [] (auto&&...) {};
        patch.handleOutputEvent = [] (auto&&...) {};

       #if CMAJ_USE_QUICKJS_WORKER
        enableQuickJSPatchWorker (patch);
       #else
        enableWebViewPatchWorker (patch);
       #endif

        patch.setAutoRebuildOnFileChange (engineType == EngineType::JIT);
    }
};

//==============================================================================
struct FrequencyAndBlockSize
{
    double frequency;
    uint32_t maxBlockSize;
};

//==============================================================================
template <typename PatchClass>
Environment::VirtualFileSystem createVirtualFileSystem()
{
    return
    {
        [] (const auto& f) -> std::unique_ptr<std::istream>
        {
            for (auto& file : PatchClass::files)
                if (f == file.name)
                    return std::make_unique<std::istringstream> (std::string (file.content), std::ios::binary);

            return {};
        },
        [] (const auto& path) -> std::filesystem::path { return path; },
        [] (const auto&) -> std::filesystem::file_time_type { return {}; },
        [] (const auto& f)
        {
            for (auto& file : PatchClass::files)
                if (f == file.name)
                    return true;

            return false;
        }
    };
}

template <typename PatchClass>
Environment createGeneratedCppEnvironment()
{
    using PerformerClass = typename PatchClass::PerformerClass;

    return
    {
        Environment::EngineType::AOT,
        [] { return cmaj::createEngineForGeneratedCppProgram<PerformerClass>(); },
        createVirtualFileSystem<PatchClass>(),
    };
}

inline cmaj::PatchManifest::View findDefaultViewForPatch (const cmaj::Patch& patch)
{
    if (auto manifest = patch.getManifest())
        if (auto* maybeView = manifest->findDefaultView())
            return *maybeView;

    return {};
}

//==============================================================================
#if CHOC_LINUX
/// Returns the GtkPlug that addChildView() put this view into, or nullptr if there isn't one.
inline GtkWidget* findPlugForView (void* view)
{
    if (view == nullptr)
        return nullptr;

    auto container = gtk_widget_get_parent (GTK_WIDGET (view));
    return container != nullptr && GTK_IS_PLUG (container) ? container : nullptr;
}

/// Hosts provide X11 windows, so this makes GTK use X11 even in a Wayland session (where it'll
/// go through XWayland). It only has an effect if it's called before GTK is initialised.
inline void selectX11Backend()
{
    // Each call leaks the previous setting, so this only makes one
    [[maybe_unused]] static const bool hasBeenSet = (gdk_set_allowed_backends ("x11,*"), true);
}

/// Returns true if addChildView() can work with the display that GTK is using.
inline bool isUsingX11Display()
{
    return gtk_init_check (nullptr, nullptr) && GDK_IS_X11_DISPLAY (gdk_display_get_default());
}

/// Dispatches any events that are waiting for GTK or choc::messageloop. Hosts don't necessarily
/// run a GLib message loop, so a plugin needs to call this regularly on the main thread.
inline void dispatchPendingMessages()
{
    // If this is being called by a GLib message loop, then there's no need to do its job
    if (g_main_depth() > 0)
        return;

    // If the host deletes its window, there may still be events queued for the view that was
    // inside it. Handling those can cause X errors, which would terminate the process.
    auto display = gdk_display_get_default();
    auto x11Display = GDK_IS_X11_DISPLAY (display) ? display : nullptr;

    if (x11Display != nullptr)
        gdk_x11_display_error_trap_push (x11Display);

    // The time limit stops a continuous stream of events from blocking the host
    auto endTime = g_get_monotonic_time() + 10000;

    while (g_main_context_iteration (nullptr, FALSE) && g_get_monotonic_time() < endTime)
    {}

    if (x11Display != nullptr)
        gdk_x11_display_error_trap_pop_ignored (x11Display);
}

/// Asks the X server whether a window exists.
inline bool isExistingX11Window (GdkDisplay* display, ::Window windowID)
{
    auto window = gdk_x11_window_foreign_new_for_display (display, windowID);

    if (window == nullptr)
        return false;

    // GDK may have returned a cached object for a window that has since been deleted,
    // so this makes a request which will fail if that's the case
    int x, y, width, height;
    gdk_x11_display_error_trap_push (display);
    gdk_window_get_geometry (window, &x, &y, &width, &height);
    auto error = gdk_x11_display_error_trap_pop (display);

    g_object_unref (window);
    return error == 0;
}

// The host may already have deleted its window, or could do so as soon as these functions
// return. An untrapped X error would terminate the process, so they ignore any errors, and
// wait until the X server has handled all of the requests.
inline void removeViewFromPlug (GtkWidget* plug, void* view)
{
    int width = 0, height = 0;
    gtk_window_get_size (GTK_WINDOW (plug), &width, &height);
    gtk_widget_set_size_request (GTK_WIDGET (view), width, height);

    auto display = gtk_widget_get_display (plug);
    gdk_x11_display_error_trap_push (display);
    gtk_container_remove (GTK_CONTAINER (plug), GTK_WIDGET (view));
    gdk_display_sync (display);
    gdk_x11_display_error_trap_pop_ignored (display);
}

inline void destroyPlug (GtkWidget* plug)
{
    auto display = gtk_widget_get_display (plug);
    gdk_x11_display_error_trap_push (display);
    gtk_widget_destroy (plug);
    gdk_display_sync (display);
    gdk_x11_display_error_trap_pop_ignored (display);
}
#endif

/// This should be called before deleting a view that was added with addChildView(), as
/// on macOS and Linux the parent retains its children, so would be left showing a dead view.
inline bool removeFromParentView (void* view)
{
  #if CHOC_OSX
    CHOC_AUTORELEASE_BEGIN
    choc::objc::call<void> ((id) view, "removeFromSuperview");
    CHOC_AUTORELEASE_END
    return true;
  #elif CHOC_LINUX
    if (auto plug = findPlugForView (view))
    {
        removeViewFromPlug (plug, view);
        destroyPlug (plug);
        return true;
    }

    return false;
  #else
    // On Windows, destroying a child window also removes it from its parent
    (void) view;
    return false;
  #endif
}

#if CHOC_LINUX
// If the host closes its window while a view is still inside it, GTK would respond by
// destroying the view, so this takes the view out before that can happen. The plug gets a
// delete-event if the host ejects it, or a destroy-event if its window is just deleted.
inline gboolean removeViewWhenPlugCloses (GtkWidget* plug, GdkEvent*, gpointer view)
{
    if (findPlugForView (view) == plug)
    {
        removeViewFromPlug (plug, view);

        // GDK can still be using the plug's window when it sends these events, so it mustn't
        // be destroyed until later
        g_object_ref (plug);
        g_idle_add ([] (gpointer p) -> gboolean
        {
            destroyPlug (GTK_WIDGET (p));
            g_object_unref (p);
            return G_SOURCE_REMOVE;
        }, plug);
    }

    return TRUE;
}
#endif

/// Embeds a view (as returned by choc::ui::WebView::getViewHandle()) in a host's window.
/// The parent is an NSView* on macOS, an HWND on Windows, and on Linux it's an X11 window
/// ID cast to a pointer, which is how plugin hosts provide it.
inline bool addChildView (void* parent, void* child)
{
  #if CHOC_OSX
    try
    {
        choc::objc::call<void> ((id) parent, "addSubview:", (id) child);
        return true;
    }
    catch (...) {}

    return false;
  #elif CHOC_WINDOWS
    if (SetParent (static_cast<HWND> (child), static_cast<HWND> (parent)) == nullptr)
        return false;

    ShowWindow (static_cast<HWND> (child), SW_SHOWNA);
    return true;
  #elif CHOC_LINUX
    auto display = gdk_display_get_default();

    if (parent == nullptr || child == nullptr || ! GDK_IS_X11_DISPLAY (display))
        return false;

    auto parentID = static_cast<::Window> (reinterpret_cast<uintptr_t> (parent));

    if (! isExistingX11Window (display, parentID))
        return false;

    removeFromParentView (child);

    auto plug = gtk_plug_new (parentID);

    if (! gtk_plug_get_embedded (GTK_PLUG (plug)))
    {
        gtk_widget_destroy (plug);
        return false;
    }

    // While it has no parent, the view's size is kept in its size request
    int width = -1, height = -1;
    gtk_widget_get_size_request (GTK_WIDGET (child), &width, &height);

    if (width > 0 && height > 0)
        gtk_window_resize (GTK_WINDOW (plug), width, height);

    // If its content has no minimum size, a GtkWindow can't be made smaller than 200x200
    gtk_widget_set_size_request (GTK_WIDGET (child), 1, 1);

    gdk_x11_display_error_trap_push (display);
    gtk_container_add (GTK_CONTAINER (plug), GTK_WIDGET (child));
    gtk_widget_show_all (plug);

    g_signal_connect (plug, "delete-event",  G_CALLBACK (removeViewWhenPlugCloses), child);
    g_signal_connect (plug, "destroy-event", G_CALLBACK (removeViewWhenPlugCloses), child);

    // GtkPlug waits for its parent to map it, which one that doesn't implement XEmbed won't do
    gdk_window_show (gtk_widget_get_window (plug));
    gdk_display_sync (display);

    if (gdk_x11_display_error_trap_pop (display) != 0)
    {
        removeFromParentView (child);
        return false;
    }

    return true;
  #else
    (void) parent;
    (void) child;
    return false;
  #endif
}

/// Sets the size of a view, in physical pixels on Windows and Linux, or points on macOS.
inline bool setViewSize (void* view, uint32_t width, uint32_t height)
{
  #if CHOC_OSX
    CHOC_AUTORELEASE_BEGIN
    auto frame = choc::objc::CGRect {{ 0, 0 }, { (choc::objc::CGFloat) width, (choc::objc::CGFloat) height }};
    choc::objc::call<void> ((id) view, "setFrame:", frame);
    CHOC_AUTORELEASE_END
    return true;
  #elif CHOC_WINDOWS
    return MoveWindow (static_cast<HWND> (view), 0, 0, static_cast<int> (width), static_cast<int> (height), true);
  #elif CHOC_LINUX
    if (view == nullptr)
        return false;

    auto scale = gtk_widget_get_scale_factor (GTK_WIDGET (view));
    auto scaledWidth  = std::max (1, static_cast<int> (width) / scale);
    auto scaledHeight = std::max (1, static_cast<int> (height) / scale);

    if (auto plug = findPlugForView (view))
        gtk_window_resize (GTK_WINDOW (plug), scaledWidth, scaledHeight);
    else
        gtk_widget_set_size_request (GTK_WIDGET (view), scaledWidth, scaledHeight);

    return true;
  #else
    (void) view;
    (void) width;
    (void) height;
    return false;
  #endif
}

} // namespace cmaj::plugin
