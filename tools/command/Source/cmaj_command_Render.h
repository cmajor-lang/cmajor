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

#include "choc/audio/choc_MIDIFile.h"
#include "choc/gui/choc_WebView.h"
#include "../../../modules/playback/include/cmaj_PatchRenderer.h"
#include "../../../modules/playback/include/cmaj_AudioFileUtils.h"

//==============================================================================
struct RenderOptions
{
    void parseArguments (choc::ArgumentList& args)
    {
        if (args.size() == 0)
            throw std::runtime_error ("Expected a filename to play");

        if (auto input = args.removeExistingFileIfPresent ("--input"))
            inputAudioFile = input->string();

        if (auto midi = args.removeExistingFileIfPresent ("--midi"))
            inputMIDIFile  = midi->string();

        if (auto length = args.removeIntValue<int64_t> ("--length"))
        {
            if (*length < 0)
                throw std::runtime_error ("Illegal length");

            framesToRender = static_cast<uint64_t> (*length);
        }

        if (auto rate = args.removeIntValue<uint32_t> ("--rate"))
            audioOptions.sampleRate = *rate;

        if (auto chans = args.removeIntValue<uint32_t> ("--channels"))
            audioOptions.outputChannelCount = *chans;

        if (auto blockSize = args.removeIntValue<uint32_t> ("--blockSize"))
            audioOptions.blockSize = *blockSize;

        if (audioOptions.blockSize == 0)
            audioOptions.blockSize = 512;

        outputAudioFile = args.removeExistingFile ("--output").string();

        auto files = args.getAllAsExistingFiles();

        if (files.size() != 1 || files[0].extension() != ".cmajorpatch")
            throw std::runtime_error ("Expected a .cmajorpatch file");

        patchFile = files[0].string();
    }

    std::string patchFile, inputAudioFile, inputMIDIFile, outputAudioFile;
    choc::audio::io::AudioDeviceOptions audioOptions;
    uint64_t framesToRender = 0;
};


//==============================================================================
void render (choc::ArgumentList& args, const choc::value::Value& engineOptions, cmaj::BuildSettings& buildSettings)
{
    RenderOptions options;
    options.parseArguments (args);

    cmaj::PatchRenderer::Options renderOptions;
    renderOptions.audioOptions = options.audioOptions;
    renderOptions.framesToRender = options.framesToRender;

    std::unique_ptr<choc::audio::AudioFileReader> reader;

    if (! options.inputAudioFile.empty())
    {
        reader = cmaj::audio_utils::createFileReader (options.inputAudioFile);

        if (reader == nullptr)
            throw std::runtime_error ("Couldn't open input file");

        renderOptions.audioOptions.sampleRate = static_cast<uint32_t> (reader->getProperties().sampleRate);
        renderOptions.audioOptions.inputChannelCount = reader->getProperties().numChannels;

        if (renderOptions.framesToRender == 0)
            renderOptions.framesToRender = reader->getProperties().numFrames;

        renderOptions.readInput = [&reader] (uint64_t startFrame, choc::buffer::ChannelArrayView<float> audioInput)
        {
            return reader->readFrames (startFrame, audioInput);
        };
    }

    if (renderOptions.audioOptions.sampleRate == 0)
        throw std::runtime_error ("If no input file is provided, use --rate=<rate> to specify the sample-rate");

    if (! options.inputMIDIFile.empty())
    {
        auto content = choc::file::loadFileAsString (options.inputMIDIFile);

        choc::midi::File midi;
        midi.load (content.data(), content.size());
        renderOptions.midiInput = midi.toSequence();

        // (by default, render up to and including the frame of the last event)
        if (renderOptions.framesToRender == 0 && ! renderOptions.midiInput.events.empty())
            renderOptions.framesToRender = 1 + cmaj::PatchRenderer::getFrameForTime (renderOptions.midiInput.events.back().timeStamp,
                                                                                     renderOptions.audioOptions.sampleRate);
    }

    if (renderOptions.framesToRender == 0)
        throw std::runtime_error ("If no input file is provided, use --length=<numFrames> to specify the number of frames to render");

    auto writer = cmaj::audio_utils::createFileWriter (options.outputAudioFile,
                                                       static_cast<double> (renderOptions.audioOptions.sampleRate),
                                                       renderOptions.audioOptions.outputChannelCount);

    if (writer == nullptr)
        throw std::runtime_error ("Couldn't open output file");

    renderOptions.writeOutput = [&writer] (choc::buffer::ChannelArrayView<const float> audioOutput)
    {
        return writer->appendFrames (audioOutput);
    };

    cmaj::PatchManifest manifest;
    manifest.createFileReaderFunctions (options.patchFile);

    choc::messageloop::initialise();

    std::optional<std::runtime_error> exceptionThrown;

    auto t = std::thread ([&]
    {
        try
        {
            std::cout << "Rendering: " << options.patchFile << std::endl;
            cmaj::PatchRenderer::render (std::move (manifest), engineOptions, buildSettings, std::move (renderOptions));
        }
        catch (const std::exception& e)
        {
            exceptionThrown = std::runtime_error (e.what());
        }
        catch (...)
        {
            exceptionThrown = std::runtime_error ("unknown exception");
        }

        choc::messageloop::stop();
    });

    choc::messageloop::run();
    t.join();

    if (exceptionThrown)
        throw *exceptionThrown;
}
