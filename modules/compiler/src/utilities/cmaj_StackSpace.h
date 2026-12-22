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

#include <cstddef>
#include <cstdint>
#include <limits>

#if defined (_WIN32)
 #include <intrin.h>

 #if ! (defined (_WINDOWS_) || defined (_PROCESSTHREADSAPI_H_))
  #if defined (_WIN64)
   extern "C" __declspec(dllimport) void __stdcall GetCurrentThreadStackLimits (unsigned long long*, unsigned long long*);
  #else
   extern "C" __declspec(dllimport) void __stdcall GetCurrentThreadStackLimits (unsigned long*, unsigned long*);
  #endif
 #endif
#elif defined (__APPLE__) || defined (__linux__)
 #include <pthread.h>
#endif

/// Marks a function that recursive code calls, so that its stack frame isn't inlined
/// into the frame used for every level of the recursion.
#if defined (_MSC_VER) && ! defined (__clang__)
 #define CMAJ_NEVER_INLINE  __declspec(noinline)
#else
 #define CMAJ_NEVER_INLINE  __attribute__((noinline))
#endif

namespace cmaj
{

//==============================================================================
/// Measures how much stack the calling thread has left, so that deeply recursive
/// code can stop with an error before it overflows the stack.
///
/// The thread's stack bounds are read when this object is created, so it must only
/// be used on the thread that created it. On platforms where the bounds can't be
/// found, the remaining space is reported as unlimited.
struct StackSpace
{
    StackSpace() : lowestAddress (findLowestStackAddress()) {}

    /// Returns an object for the calling thread, whose bounds are only read once per thread.
    static const StackSpace& forCurrentThread()
    {
        static thread_local StackSpace stackSpace;
        return stackSpace;
    }

    /// The stack that recursive compiler code checks it has left before going deeper, which
    /// leaves room to report an error, and for the work done between checks.
    static constexpr size_t minimumForCompiler = 128 * 1024;

    /// Returns the number of bytes between the caller's stack frame and the end of the stack.
    size_t getRemaining() const
    {
        if (lowestAddress == 0)
            return std::numeric_limits<size_t>::max();

        auto current = getCurrentPosition();
        return current > lowestAddress ? static_cast<size_t> (current - lowestAddress) : 0;
    }

    bool hasLessThan (size_t numBytes) const      { return getRemaining() < numBytes; }

private:
    uintptr_t lowestAddress;

    static uintptr_t getCurrentPosition()
    {
       #if defined (_MSC_VER) && ! defined (__clang__)
        return reinterpret_cast<uintptr_t> (_AddressOfReturnAddress());
       #elif defined (_WIN32) || defined (__APPLE__) || defined (__linux__)
        return reinterpret_cast<uintptr_t> (__builtin_frame_address (0));
       #else
        return 0;
       #endif
    }

    static uintptr_t findLowestStackAddress()
    {
       #if defined (_WIN32)
        #if defined (_WIN64)
         unsigned long long low = 0, high = 0;
        #else
         unsigned long low = 0, high = 0;
        #endif
        GetCurrentThreadStackLimits (&low, &high);
        return static_cast<uintptr_t> (low);
       #elif defined (__APPLE__)
        auto thread = pthread_self();
        auto top = reinterpret_cast<uintptr_t> (pthread_get_stackaddr_np (thread));
        auto size = static_cast<uintptr_t> (pthread_get_stacksize_np (thread));
        return top > size ? top - size : 0;
       #elif defined (__linux__)
        uintptr_t low = 0;
        pthread_attr_t attr;

        if (pthread_getattr_np (pthread_self(), &attr) == 0)
        {
            void* address = nullptr;
            size_t size = 0;

            if (pthread_attr_getstack (&attr, &address, &size) == 0)
                low = reinterpret_cast<uintptr_t> (address);

            pthread_attr_destroy (&attr);
        }

        return low;
       #else
        return 0;
       #endif
    }
};

} // namespace cmaj
