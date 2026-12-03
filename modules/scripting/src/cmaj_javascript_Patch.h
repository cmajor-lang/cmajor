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

#include <random>
#include <sstream>

#include "choc/audio/choc_MIDIFile.h"
#include "../../../include/cmajor/helpers/cmaj_Patch.h"
#include "../../../include/cmajor/helpers/cmaj_PatchWorker_WebView.h"
#include "../../playback/include/cmaj_PatchRenderer.h"

namespace cmaj::javascript
{

//==============================================================================
struct PatchLibrary
{
    void bind (choc::javascript::Context& context)
    {
        context.registerFunction ("loadAndTestPatch", [this] (choc::javascript::ArgumentList args) -> choc::value::Value
        {
            choc::value::Value lastError;
            cmaj::Patch patch;

            enableWebViewPatchWorker (patch);

            patch.setHostDescription ("Cmajor Test");

            auto engineOptions = args[1];

            patch.createEngine = [this, engineOptions]
            {
                auto engine = cmaj::Engine::create (engineType, engineOptions);
                engine.setBuildSettings (buildSettings);
                return engine;
            };

            patch.statusChanged = [&lastError] (const cmaj::Patch::Status& s)
            {
                lastError = createErrorObject (s.messageList);
            };

            auto params = patch.getPlaybackParams();

            if (auto rate = args[2])
                params.sampleRate = rate->getWithDefault<double> (0);

            if (auto blockSize = args[3])
                params.blockSize = static_cast<uint32_t> (blockSize->getWithDefault<int32_t> (0));

            patch.setPlaybackParams (params);

            if (auto file = args[0])
            {
                if (patch.loadPatchFromFile (file->toString(), true))
                    lastError = choc::value::Value();
            }
            else
            {
                lastError = createErrorObject ("No file parameter");
            }

            auto returnValue = lastError;

            patch.unload();

            return returnValue;
        });

        context.registerFunction ("renderPatch", [this] (choc::javascript::ArgumentList args) -> choc::value::Value
        {
            if (auto options = args[0]; options != nullptr && options->isObject())
                return renderPatch (*options);

            return createErrorObject ("Expected an object containing the render options");
        });
    }

    //==============================================================================
    /// Renders a patch in the same way as `cmaj render`. The options object contains:
    ///
    ///   patch           - the path of a .cmajorpatch file, or..
    ///   source          - ..the Cmajor source code of a patch, which is given a
    ///                     manifest made from the `manifest` property (if present)
    ///   engine          - the engine options
    ///   sampleRate, blockSize, frames, inputChannels, outputChannels
    ///   inputFile       - an optional audio file to use as input
    ///   midiFile        - an optional MIDI file to play, or..
    ///   midi            - ..a description of one: { timeFormat, tempo, events }, where
    ///                     timeFormat is the file's ticks per quarter-note, tempo is an
    ///                     optional number of microseconds per quarter-note, and events
    ///                     is an array of [tick, [byte0, byte1...]]
    ///
    /// Returns the output as an array of channels, each an array of samples, or an error object.
    choc::value::Value renderPatch (const choc::value::ValueView& options)
    {
        choc::buffer::ChannelArrayBuffer<float> output;
        choc::buffer::FrameCount framesWritten = 0;
        std::unique_ptr<choc::audio::AudioFileReader> reader;

        auto error = catchAllErrors (true, [&]
        {
            cmaj::PatchRenderer::Options renderOptions;
            auto& audioOptions = renderOptions.audioOptions;

            audioOptions.sampleRate         = static_cast<uint32_t> (options["sampleRate"].getWithDefault<int64_t> (44100));
            audioOptions.blockSize          = static_cast<uint32_t> (options["blockSize"].getWithDefault<int64_t> (512));
            audioOptions.inputChannelCount  = static_cast<uint32_t> (options["inputChannels"].getWithDefault<int64_t> (0));
            audioOptions.outputChannelCount = static_cast<uint32_t> (options["outputChannels"].getWithDefault<int64_t> (2));
            renderOptions.framesToRender    = static_cast<uint64_t> (options["frames"].getWithDefault<int64_t> (0));

            if (auto inputFile = options["inputFile"].toString(); ! inputFile.empty())
            {
                reader = cmaj::audio_utils::createFileReader (inputFile);

                if (reader == nullptr)
                    throw std::runtime_error ("Couldn't open input file " + inputFile);

                audioOptions.inputChannelCount = reader->getProperties().numChannels;

                renderOptions.readInput = [&reader] (uint64_t startFrame, choc::buffer::ChannelArrayView<float> audioInput)
                {
                    return reader->readFrames (startFrame, audioInput);
                };
            }

            if (auto midiFile = options["midiFile"].toString(); ! midiFile.empty())
            {
                auto content = choc::file::loadFileAsString (midiFile);
                choc::midi::File midi;
                midi.load (content.data(), content.size());
                renderOptions.midiInput = midi.toSequence();
            }
            else if (auto midi = options["midi"]; midi.isObject())
            {
                choc::midi::File file;
                createMIDIFile (file, midi);
                renderOptions.midiInput = file.toSequence();
            }

            // (the result is returned as arrays, which choc::value limits to about a million elements)
            constexpr uint64_t maxFrames = 1000000;

            if (renderOptions.framesToRender == 0 || renderOptions.framesToRender > maxFrames)
                throw std::runtime_error ("The number of frames must be between 1 and " + std::to_string (maxFrames));

            output.resize ({ audioOptions.outputChannelCount, static_cast<choc::buffer::FrameCount> (renderOptions.framesToRender) });

            renderOptions.writeOutput = [&output, &framesWritten] (choc::buffer::ChannelArrayView<const float> block)
            {
                auto end = framesWritten + block.getNumFrames();
                copy (output.getFrameRange ({ framesWritten, end }), block);
                framesWritten = end;
                return true;
            };

            auto engineOptions = choc::value::Value (options["engine"]);

            if (! engineOptions.isObject())
                engineOptions = choc::value::createObject ({}, "engine", engineType);

            cmaj::PatchRenderer::render (createManifest (options), engineOptions, buildSettings, std::move (renderOptions));
        });

        if (! error.isVoid())
            return error;

        return choc::value::createArray (output.getNumChannels(), [&] (uint32_t channel)
        {
            return choc::value::createArray (framesWritten, [&output, channel] (uint32_t frame)
            {
                return output.getSample (channel, frame);
            });
        });
    }

    static cmaj::PatchManifest createManifest (const choc::value::ValueView& options)
    {
        cmaj::PatchManifest manifest;

        if (auto patchFile = options["patch"].toString(); ! patchFile.empty())
        {
            manifest.createFileReaderFunctions (patchFile);
            return manifest;
        }

        if (! options["source"].isString())
            throw std::runtime_error ("Expected either a patch or source property");

        auto manifestJSON = choc::value::createObject ({},
                                                       "CmajorVersion", 1,
                                                       "ID", "dev.cmajor.test.render",
                                                       "version", "1.0",
                                                       "name", "Test",
                                                       "source", "test.cmajor");

        if (auto extraProperties = options["manifest"]; extraProperties.isObject())
            extraProperties.visitObjectMembers ([&] (std::string_view name, const choc::value::ValueView& value)
            {
                manifestJSON.setMember (name, value);
            });

        auto files = std::make_shared<std::unordered_map<std::string, std::string>>();
        (*files)["test.cmajorpatch"] = choc::json::toString (manifestJSON, true);
        (*files)["test.cmajor"] = options["source"].toString();

        manifest.initialiseWithVirtualFile ("test.cmajorpatch",
            [files] (const std::string& f) -> std::shared_ptr<std::istream>
            {
                if (auto i = files->find (f); i != files->end())
                    return std::make_shared<std::istringstream> (i->second);

                return {};
            },
            [] (const std::string& f) { return f; },
            [] (const std::string&) { return std::filesystem::file_time_type(); },
            [files] (const std::string& f) { return files->find (f) != files->end(); });

        return manifest;
    }

    static void createMIDIFile (choc::midi::File& file, const choc::value::ValueView& description)
    {
        file.timeFormat = static_cast<int16_t> (description["timeFormat"].getWithDefault<int64_t> (480));
        file.tracks.resize (1);
        auto& events = file.tracks.front().events;

        if (auto tempo = description["tempo"]; ! tempo.isVoid())
        {
            auto microsecondsPerQuarterNote = static_cast<uint32_t> (tempo.getWithDefault<int64_t> (500000));

            uint8_t data[] = { 0xff, 0x51, 0x03,
                               static_cast<uint8_t> (microsecondsPerQuarterNote >> 16),
                               static_cast<uint8_t> (microsecondsPerQuarterNote >> 8),
                               static_cast<uint8_t> (microsecondsPerQuarterNote) };

            events.push_back ({ choc::midi::LongMessage (data, sizeof (data)), 0 });
        }

        for (const auto& event : description["events"])
        {
            if (event.size() != 2 || ! event[1].isArray())
                throw std::runtime_error ("Expected each MIDI event to be [tick, [bytes]]");

            std::vector<uint8_t> bytes;

            for (const auto& b : event[1])
                bytes.push_back (static_cast<uint8_t> (b.getWithDefault<int64_t> (0)));

            events.push_back ({ choc::midi::LongMessage (bytes.data(), bytes.size()),
                                static_cast<uint32_t> (event[0].getWithDefault<int64_t> (0)) });
        }
    }

    std::string engineType;
    cmaj::BuildSettings buildSettings;
};

}
