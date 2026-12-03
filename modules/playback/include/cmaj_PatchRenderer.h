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

#include <thread>

#include <cmath>
#include "choc/audio/choc_MIDISequence.h"
#include "choc/audio/io/choc_RenderingAudioMIDIPlayer.h"
#include "cmaj_PatchPlayer.h"

namespace cmaj
{

//==============================================================================
/// Renders a patch offline through a PatchPlayer and a RenderingAudioMIDIPlayer,
/// feeding it a block of input audio and MIDI at a time. This is the engine behind
/// `cmaj render`, and the test library's renderPatch() function.
struct PatchRenderer
{
    struct Options
    {
        /// The sample rate, block size and channel counts to render with
        choc::audio::io::AudioDeviceOptions audioOptions;

        /// The number of frames to write to the output
        uint64_t framesToRender = 0;

        /// MIDI to send to the patch, with time-stamps in seconds
        choc::midi::Sequence midiInput;

        /// If provided, this is called to fill each block of input audio, starting at
        /// the given frame. It should return false if it fails.
        std::function<bool(uint64_t startFrame, choc::buffer::ChannelArrayView<float>)> readInput;

        /// This is called with each block of output audio (the last one is truncated
        /// to framesToRender). It should return false if it fails.
        std::function<bool(choc::buffer::ChannelArrayView<const float>)> writeOutput;
    };

    /// Builds the patch and renders it, blocking until it has finished.
    /// The message loop must be running on another thread while this is called.
    /// Throws a std::runtime_error if the patch fails to build or the render fails.
    static void render (PatchManifest&& manifest,
                        const choc::value::Value& engineOptions,
                        const cmaj::BuildSettings& buildSettings,
                        Options&& options)
    {
        PatchRenderer renderer (engineOptions, buildSettings, std::move (options));
        renderer.run (std::move (manifest));
    }

    /// Returns the frame index at which an event with the given time-stamp (in seconds)
    /// is delivered, relative to the start of the render.
    /// This rounds to the nearest frame rather than truncating, because a time-stamp
    /// converted from a MIDI file's ticks is often a hair below the exact frame (e.g.
    /// 55999.99999999999 rather than 56000).
    static uint64_t getFrameForTime (double timeInSeconds, double sampleRate)
    {
        auto frame = std::round (timeInSeconds * sampleRate);
        return frame > 0 ? static_cast<uint64_t> (frame) : 0;
    }

private:
    //==============================================================================
    PatchRenderer (const choc::value::Value& engineOptions,
                   const cmaj::BuildSettings& buildSettings,
                   Options&& o)
        : options (std::move (o)),
          patchPlayer (engineOptions, buildSettings, false)
    {
        if (options.audioOptions.sampleRate == 0)
            throw std::runtime_error ("The sample rate must be specified");

        if (options.audioOptions.blockSize == 0)
            options.audioOptions.blockSize = 512;

        sampleRate = static_cast<double> (options.audioOptions.sampleRate);
        options.midiInput.sortEvents();

        if (options.framesToRender == 0)
            throw std::runtime_error ("The number of frames to render must be specified");
    }

    void run (PatchManifest&& manifest)
    {
        std::string loadErrors;

        patchPlayer.onStatusChange = [&loadErrors] (const cmaj::Patch::Status& s)
        {
            if (s.messageList.hasErrors())
                loadErrors = s.messageList.toString();
        };

        struct ClearStatusCallback
        {
            ~ClearStatusCallback()   { player.onStatusChange = {}; }
            PatchPlayer& player;
        };

        ClearStatusCallback clearStatusCallback { patchPlayer };

        patchPlayer.setAudioMIDIPlayer (std::make_shared<choc::audio::io::RenderingAudioMIDIPlayer> (options.audioOptions,
            [this] (choc::buffer::ChannelArrayView<float> audioInput,
                    std::vector<choc::midi::ShortMessage>& midiMessages,
                    std::vector<uint32_t>& midiMessageTimes) -> bool
            {
                return provideInput (audioInput, midiMessages, midiMessageTimes);
            },
            [this] (const choc::buffer::ChannelArrayView<const float>& audioOutput) -> bool
            {
                return handleOutput (audioOutput);
            }));

        auto loaded = patchPlayer.patch.loadPatchFromManifest (std::move (manifest), true);

        if (! loadErrors.empty())
            throw std::runtime_error (loadErrors);

        if (! loaded)
            throw std::runtime_error ("Could not load patch");

        patchPlayer.startPlayback();

        while (! finished)
            std::this_thread::sleep_for (std::chrono::milliseconds (2));

        // (this stops the rendering thread)
        patchPlayer.setAudioMIDIPlayer ({});

        if (! renderError.empty())
            throw std::runtime_error (renderError);
    }

    bool provideInput (choc::buffer::ChannelArrayView<float> audioInput,
                       std::vector<choc::midi::ShortMessage>& midiMessages,
                       std::vector<uint32_t>& midiMessageTimes)
    {
        if (framesRendered >= options.framesToRender)
            return finish();

        if (options.readInput)
        {
            if (! options.readInput (framesRendered, audioInput))
                return finish ("Failed to read from audio input");
        }
        else
        {
            audioInput.clear();
        }

        // Each event's time is converted to a frame once, and the events for this block
        // are those whose frames lie within it. (Comparing the times with a block end time
        // that's accumulated in seconds instead would put an event on a block boundary in
        // either block, depending on rounding errors).
        auto blockEnd = framesRendered + audioInput.getNumFrames();
        auto& midiEvents = options.midiInput.events;

        for (; nextMIDIEvent < midiEvents.size(); ++nextMIDIEvent)
        {
            auto& midiEvent = midiEvents[nextMIDIEvent];
            auto frame = std::max (getFrameForTime (midiEvent.timeStamp, sampleRate), framesRendered);

            if (frame >= blockEnd)
                break;

            if (midiEvent.message.isShortMessage())
            {
                midiMessages.emplace_back (midiEvent.message);
                midiMessageTimes.push_back (static_cast<uint32_t> (frame - framesRendered));
            }
        }

        return true;
    }

    bool handleOutput (choc::buffer::ChannelArrayView<const float> audioOutput)
    {
        auto numFrames = std::min (static_cast<uint64_t> (audioOutput.getNumFrames()),
                                   options.framesToRender - framesRendered);

        if (options.writeOutput && ! options.writeOutput (audioOutput.getStart (static_cast<choc::buffer::FrameCount> (numFrames))))
            return finish ("Failed to write to audio output");

        framesRendered += numFrames;
        return true;
    }

    bool finish (std::string error = {})
    {
        renderError = std::move (error);
        finished = true;
        return false;
    }

    //==============================================================================
    Options options;
    PatchPlayer patchPlayer;
    double sampleRate = 0;
    uint64_t framesRendered = 0;
    size_t nextMIDIEvent = 0;
    std::atomic<bool> finished { false };
    std::string renderError;
};

} // namespace cmaj
