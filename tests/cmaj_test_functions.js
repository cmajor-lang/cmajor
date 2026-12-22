//
//     ,ad888ba,                              88
//    d8"'    "8b
//   d8            88,dba,,adba,   ,aPP8A.A8  88     (C)2024 Cmajor Software Ltd
//   Y8,           88    88    88  88     88  88
//    Y8a.   .a8P  88    88    88  88,   ,88  88     https://cmajor.dev
//     '"Y888Y"'   88    88    88  '"8bbP"Y8  88
//                                           ,88
//                                        888P"
//
//  This code may be used under either a GPLv3 or commercial
//  license: see LICENSE.md for more details.


/*
    This file defines the set of standard unit-test functions that are built
    into the test suite.

    Any functions in here can be invoked inside a .cmajtest file by putting them
    on a line that starts with a double-hash. So for example:

    ## expectError ("2:11: error: Array elements cannot be references")

    will invoke the expectError() function declared below.

    You can run a .cmajtest file with the command line utility:

      $ cmaj test mytest.cmajtest

    The tests in this file are built into the app, but you can also write your
    own functions, using these as a guide to how to do that.
*/

'use strict';

//==============================================================================
/// This class can be used to parse a patch manifest to get a list of its
/// source files, and to resolve its externals.
class PatchManifest
{
    constructor (testSection, file)
    {
        this.testSection = testSection;
        this.manifestFile = file;
        this.manifest = JSON.parse (this.manifestFile.read());

        if (! this.manifest?.CmajorVersion)
            this.error = { severity: "error", fullDescription: "Not a valid manifest" };
    }

    createProgram()
    {
        const program = new Program();

        let transformer;

        if (this.manifest.sourceTransformer != null)
            transformer = new SourceTransformer (this.manifestFile.getSibling (this.manifest.sourceTransformer).path);

        for (const source of this.getSourceFiles())
        {
            let sourceToParse = source;

            if (transformer)
            {
                // this.testSection.logMessage (sourceToParse);

                let response = transformer.transform (source.path, source.read());

                if (isError (response))
                    return response;

                sourceToParse = response;
            }

            const error = program.parse (sourceToParse);

            if (isError (error))
            {
                program.release();
                return error;
            }
        }

        return program;
    }

    getSourceFiles()
    {
        let list = [];

        if (Array.isArray (this.manifest.source))
        {
            for (let i = 0; i < this.manifest.source.length; ++i)
                list.push (this.manifestFile.getSibling (this.manifest.source[i]));
        }
        else
        {
            list.push (this.manifestFile.getSibling (this.manifest.source));
        }

        return list;
    }

    getExternals()
    {
        let externals = {};

        const externalDefs = this.manifest.externals;

        if (externalDefs)
            for (const [key, value] of Object.entries (externalDefs))
                externals[key] = this.replaceStringsWithAudioData (value);

        return externals;
    }

    replaceStringsWithAudioData (o)
    {
        if (! o)
            return o;

        if (typeof o == "string")
        {
            const audioFile = this.manifestFile.getSibling (o);
            const audioData = audioFile.readAudioData();

            if (typeof audioData == "object" && ! isError (audioData))
                return audioData;
        }

        if (Array.isArray (o))
        {
            for (let i = 0; i < o.size; ++i)
                o[i] =  this.replaceStringsWithAudioData (o[i]);
        }

        if (typeof o == "object")
        {
            for (let i in o)
                if (Object.prototype.hasOwnProperty.call (o, i))
                    o[i] =  this.replaceStringsWithAudioData (o[i]);
        }

        return o;
    }
}

//==============================================================================
/*  This test attempts to compile and run a processor, checking its output.

    Helper function to ensure that cpp performer tests on windows do not trigger
    a test failure, but an unsupported test. Failing with a 'Failed to compile 'xxx' is not recognized
*/
function reportFailOrUnsupported (testSection, error)
{
    if (error.message.substring (0, 19) == "Failed to compile '")
    {
        testSection.reportUnsupported (error);
        return;
    }


    testSection.reportFail (error);
}

//==============================================================================
/*  This test attempts to compile and run a processor, checking its output.

    The test expects to find a main processor which has an output stream (or an
    output event) that emits int32 values.

    It will then run the processor, reading frames (or events) from its output,
    and uses them in the following way:

    - if it encounters a 1, it continues rendering
    - if it encounters a 0, it stops and marks the test as having failed
    - when it encounters a -1, it stops the test

    This lets you write a processor that performs a rendering task and checks its
    own output, sending a stream of 1s if all is well, or a 0 if not.

    (Obviously if the code fails to compile or a processor can't be found, then
    the test fails)

    e.g.
    ## testProcessor()
*/
function testProcessor (expectedResult, options)
{
    let sampleCount = 100;
    let testSection = getCurrentTestSection();

    let timingInfo = {};
    let engine = buildEngineWithLoadedProgram (testSection, options, timingInfo);

    if (isError (engine))
    {
        testSection.reportFail (engine);
        return;
    }

    let outputs = engine.getOutputEndpoints();
    let resultHandle = engine.getEndpointHandle (outputs[0].endpointID);

    let error = engine.link();

    if (isError (error))
    {
        testSection.reportFail (error);
        return;
    }

    let performer = engine.createPerformer();
    performer.setBlockSize (sampleCount);
    error = performer.advance();

    if (isError (error))
    {
        testSection.reportFail (error);
        return;
    }

    let results = [];

    if (outputs[0].endpointType == "event")
    {
        let events = performer.getOutputEvents (resultHandle);

        for (let i = 0; i < events.length; ++i)
            results.push (events[i].event);
    }
    else if (outputs[0].endpointType == "stream")
    {
        results = performer.getOutputFrames (resultHandle);
    }
    else
    {
        testSection.reportFail ("Unsupported output endpoint type " + outputs[0].endpointType);
        return;
    }

    let successes = 0;
    let fails = 0;

    for (let i = 0; i < results.length; ++i)
    {
        const value = results[i];

        if (value < 0)
            break;

        if (value > 0)
            ++successes;
        else
            ++fails;
    }

    const outputResult = (successes > 0 && fails == 0);

    if (expectedResult === undefined || expectedResult)
    {
        if (outputResult)
            testSection.reportSuccess();
        else
            testSection.reportFail ("Processor test failed");
    }
    else
    {
        if (! outputResult)
            testSection.reportSuccess();
        else
            testSection.reportFail ("Processor test succeeded but we were expecting it to fail");
    }
}

//==============================================================================
/*  This test passes if the code compiles with the same error provided as an
    argument.

    The chunk of code that is provided is implicitly wrapped in a namespace before
    being compiled, so you can write compact tests that just contain a bare list
    of functions (it's normally a syntax error to declare a function at global scope).
    If you want to

    ## expectError ("2:11: error: Array elements cannot be references")

    The expected error can also be a regular expression, which only has to match
    part of the error, e.g.

    ## expectError (/error: Ran out of stack space/)

    If you perform this test with no arguments, i.e:

    ## expectError

    ..then it will re-write this line in your test file, adding the actual error
    encountered, which makes it easy to get the correct error string into the test
    file without needing to copy-paste it from the compiler output manually.
*/
function expectError (expectedError, options)
{
    let testSection = getCurrentTestSection();
    checkCompileError (testSection, testSection.source, expectedError, options, true);
}

/*  Like expectError, but compiles the code that is passed in rather than the block
    from the test file, so that a custom test function can generate the code, e.g.

    function expectErrorInRepeatedCode (code, count, expectedError)
    {
        expectErrorInSource (code.repeat (count), expectedError);
    }

    ## expectErrorInRepeatedCode ("int a; ", 10, /error: /)
*/
function expectErrorInSource (source, expectedError, options)
{
    checkCompileError (getCurrentTestSection(), source, expectedError, options, false);
}

function compileErrorMatches (errorLine, expectedError)
{
    if (expectedError instanceof RegExp)
        return expectedError.test (errorLine);

    return errorLine == expectedError;
}

function checkCompileError (testSection, source, expectedError, options, canUpdateTestHeader)
{
    let sourceToCompile;

    if (options != null && options.doNotWrapInTestNamespace)
        sourceToCompile = source + testSection.globalSource;
    else
        sourceToCompile = "namespace tests { " + source + " }\n"
                            + "processor TestProcessor { output stream float32 out; void main() { advance(); } }\n"
                            + testSection.globalSource;

    let program = new Program();
    let error = program.parse (sourceToCompile);
    let newErrorLine = getErrorReportString (error);

    if (! isError (error))
    {
        let engine = createEngine (options);
        updateBuildSettings (engine, 44100, 1024, false, options);

        error = engine.load (program);
        newErrorLine += getErrorReportString (error);

        if (! isError (error))
            newErrorLine += getErrorReportString (engine.link());
    }

    if (newErrorLine.length == 0)
    {
        testSection.reportFail ("Failed to fail");
        return;
    }

    if (expectedError == null || expectedError.length == 0)
    {
        if (! canUpdateTestHeader)
        {
            testSection.reportFail ("No expected error was given");
            testSection.logMessage ("Got       " + newErrorLine);
            return;
        }

        testSection.reportSuccess();
        testSection.logMessage ("Updating error text to '" + newErrorLine + "'");

        if (options == null)
            testSection.updateTestHeader ("## expectError (\"" + newErrorLine.replace (/\"/g, "\\\"") + "\")");
        else
            testSection.updateTestHeader ("## expectError (\"" + newErrorLine.replace (/\"/g, "\\\"") + "\", " + JSON.stringify (options) + ")");
    }
    else if (compileErrorMatches (newErrorLine, expectedError))
    {
        testSection.reportSuccess();
    }
    else
    {
        if (newErrorLine.substring (0, 26) == "error: Failed to compile '")
        {
            testSection.reportUnsupported (error);
            return;
        }

        testSection.logCompilerError (error);
        testSection.reportFail ("error mismatch");

        testSection.logMessage ("Expecting " + expectedError);
        testSection.logMessage ("Got       " + newErrorLine);
    }
}

//==============================================================================
/*
    This test takes the code provided, and finds all the functions declared which
    return a bool and take no arguments. It then attempts to call each one, expecting
    them all to return true. If any return false, the test fails and it reports
    which of the functions failed.

    The chunk of code that is provided is implicitly wrapped in a namespace before
    being compiled, so you can write compact tests that just contain a bare list
    of functions (it's a syntax error to declare a function at global scope).

    ## testFunction()
*/
function testFunction (options)
{
    let testSection = getCurrentTestSection();
    let engine = createEngine (options);
    updateBuildSettings (engine, 44100, 1, ! options?.failOnWarnings, options);

    let program = new Program();
    let error = parseTestSource (program, testSection, engine, "namespace tests { ", " }");

    if (isError (error))
    {
        testSection.reportFail (error);
        return;
    }

    let functions = findTestFunctions (program);

    if (functions.length == 0)
    {
        testSection.reportFail ("No test functions found");
        return;
    }

    let callAllTestFunctions = "";

    for (let i = 0; i < functions.length; i++)
        callAllTestFunctions += "        result <- (tests::" + functions[i] + "() ? 1 : 0); advance();\n";

    let processorSource = "processor FunctionTester [[main]]\n"
                        + "{\n"
                        + "    output value int result;\n"
                        + "    void main() {\n"
                        + callAllTestFunctions
                        + "        result <- -1;\n"
                        + "        advance();\n"
                        + "    }\n"
                        + "}\n";

    error = program.parse (processorSource);

    if (isError (error))
    {
        testSection.reportFail (error);
        return;
    }

    error = engine.load (program);

    if (isError (error) || (options?.failOnWarnings && isErrorOrWarning (error)))
    {
        testSection.reportFail (error);
        return;
    }

    let outputs = engine.getOutputEndpoints();
    let resultHandle = engine.getEndpointHandle (outputs[0].endpointID);

    error = engine.link();

    if (isError (error) || (options?.failOnWarnings && isErrorOrWarning (error)))
    {
        testSection.reportFail (error);
        return;
    }

    let failingTests = [];
    let performer = engine.createPerformer();

    for (let i = 0; i < functions.length + 1; i++)
    {
        performer.setBlockSize (1);

        let error = performer.advance();

        if (isError (error))
        {
            testSection.reportFail (error);
            return;
        }

        let result = performer.getOutputValue (resultHandle);

        if (Number.isInteger (result))
        {
            if (result == 0)
                failingTests.push (functions[i]);
        }
        else
        {
            testSection.reportFail (result);
        }
    }

    if (failingTests.length != 0)
    {
        testSection.reportFail (failingTests.length + " functions failed: " + failingTests.join (", "));
        return;
    }

    testSection.reportSuccess();
}

//==============================================================================
/**
    This test just attempts to compile the code, failing if there are any errors.

    If it is given the optional argument `false` then it doesn't attempt to link
    the code, just to parse and load it into an engine.

    ## testCompile()
*/
function testCompile (options)
{
    let testLink = true;
    let testWithoutEndpoints = true;

    if (options == undefined)
        options = {};

    if (options.testLink !== undefined)             testLink             = options.testLink;
    if (options.testWithoutEndpoints !== undefined) testWithoutEndpoints = options.testWithoutEndpoints;


    let testSection = getCurrentTestSection();
    let timingInfo = {};
    let engine = buildEngineWithLoadedProgram (testSection, options, timingInfo);
    let error;

    if (isError (engine, options))
    {
        reportFailOrUnsupported (testSection, engine);
        return;
    }

    let inputs = engine.getInputEndpoints();
    let outputs = engine.getOutputEndpoints();

    for (let i = 0; i < inputs.length; i++)
        engine.getEndpointHandle (inputs[i].endpointID);

    for (let i = 0; i < outputs.length; ++i)
        engine.getEndpointHandle (outputs[i].endpointID);

    if (testLink)
    {
        error = engine.link();

        if (isError (error, options))
        {
            reportFailOrUnsupported (testSection, error);
            return;
        }
    }

    engine.unload();

    if (testWithoutEndpoints)
    {
        error = buildEngineWithLoadedProgram (testSection, options, timingInfo, engine);

        if (isError (error, options))
        {
            testSection.reportFail (error);
            return;
        }

        if (testLink)
        {
            error = engine.link();

            if (isError (error, options))
            {
                reportFailOrUnsupported (testSection, error);
                return;
            }
        }
    }

    testSection.reportSuccess();
}

//==============================================================================
/* This test checks whether the console output matches what was expected

    e.g.
    ## testConsole ("hello_world")

*/
function testConsole (expectedConsoleMsg, options)
{
    let testSection = getCurrentTestSection();
    let timingInfo = {};
    let engine = buildEngineWithLoadedProgram (testSection, options, timingInfo);

    if (isError (engine, options))
    {
        testSection.reportFail (engine);
        return;
    }

    let outputs = engine.getOutputEndpoints();
    let consoleIndex = -1;

    if (outputs)
        for (let i = 0; i < outputs.length; ++i)
            if (outputs[i].endpointID == "console")
                consoleIndex = i;

    if (consoleIndex < 0)
        testSection.reportFail ("no console output stream found");

    let consoleHandle = engine.getEndpointHandle ("console");

    if (isError (consoleHandle))
    {
        testSection.reportFail (consoleHandle);
        return;
    }

    let error = engine.link();

    if (isError (error))
    {
        testSection.reportFail (error);
        return;
    }

    let performer = engine.createPerformer();

    let framesToRender = 1024;
    let framesPerBlock = 8;
    let consoleMsg = "";

    while (framesToRender > 0)
    {
        performer.setBlockSize (framesPerBlock);
        performer.advance();

        let result = performer.getOutputEvents (consoleHandle);

        if (result)
        {
            for (let i = 0; i < result.length; i++)
            {
                if (typeof result[i].event == "object")
                    consoleMsg += JSON.stringify (result[i].event);
                else
                    consoleMsg += result[i].event;
            }
        }

        framesToRender -= framesPerBlock;
    }

    if (! expectedConsoleMsg || expectedConsoleMsg.length == 0)
    {
        testSection.reportSuccess();
        testSection.logMessage ("Updating console text to '" + consoleMsg + "'");
        testSection.updateTestHeader ("## testConsole (" + JSON.stringify (consoleMsg) + ")");
    }
    else if (consoleMsg == expectedConsoleMsg)
    {
        testSection.reportSuccess();
    }
    else
    {
        testSection.reportFail ("console mismatch");
        testSection.logMessage ("Expecting " + expectedConsoleMsg);
        testSection.logMessage ("Got       " + consoleMsg);
    }
}

//==============================================================================
/*  This test checks that a debugger would be able to put a breakpoint on each line
    which is marked with a //@break comment.

    It builds the code with debug symbols enabled, generates LLVM assembly for it,
    and checks that the line table contains an entry for every marked line, giving
    the test file and that line's number within it, as a debugger needs. It's
    only run with the llvm engine, and is reported as unsupported for other engines,
    or if no debug info can be generated for the host (e.g. on Windows).

    Unless the options give an optimisationLevel, the code is built with -O0, as
    that's what should be used when debugging.

    e.g.
    ## testBreakpointLines()

    processor P [[ main ]]
    {
        output stream float out;

        void main()
        {
            loop
            {
                out <- 1.0f;    //@break
                advance();      //@break
            }
        }
    }
*/
function testBreakpointLines (options)
{
    if (options == undefined)
        options = {};

    let testSection = getCurrentTestSection();

    // This always generates LLVM code, so running it with other engines would just repeat the same test
    if (getEngineName() != "llvm")
    {
        testSection.reportUnsupported ("engine type " + getEngineName() + " not supported");
        return;
    }

    let marker = "//@break";
    let sourceLines = testSection.source.split ("\n");
    let markedLines = [];

    for (let i = 0; i < sourceLines.length; ++i)
        if (sourceLines[i].includes (marker))
            markedLines.push (i + 1);

    if (markedLines.length == 0)
    {
        testSection.reportFail ("No lines are marked with " + marker);
        return;
    }

    let engine = createEngine (options);
    let buildSettings = engine.getBuildSettings();
    buildSettings.debugSymbols = true;
    buildSettings.optimisationLevel = 0;
    engine.setBuildSettings (buildSettings);

    let timingInfo = {};
    engine = buildEngineWithLoadedProgram (testSection, options, timingInfo, engine);

    if (isError (engine, options))
    {
        testSection.reportFail (engine);
        return;
    }

    // Any endpoints that nothing asks for get optimised away, along with their handlers
    for (let endpoint of engine.getInputEndpoints())
        engine.getEndpointHandle (endpoint.endpointID);

    for (let endpoint of engine.getOutputEndpoints())
        engine.getEndpointHandle (endpoint.endpointID);

    let result = engine.generateCode ("llvm", {});

    if (isError (result.messages))
    {
        testSection.reportFail (result.messages);
        return;
    }

    // With debug symbols, the test's code is compiled as part of the test file, with its line
    // numbers (see parseTestSource()), so the line table should refer to the file's lines.
    // The test's source starts on the line after its header.
    let firstLine = testSection.lineNum != undefined ? testSection.lineNum : 0;
    let testFileName = testSection.filename?.split (/[\\/]/).pop();

    // Each file in the line table is declared as: .file <index> "<directory>" "<name>" ...
    let testFileIndexes = new Set();

    if (testFileName != undefined)
        for (let match of result.output.matchAll (/^\s*\.file\s+(\d+)\s+"[^"]*"\s+"([^"]*)"/gm))
            if (match[2].split (/[\\/]/).pop() == testFileName)
                testFileIndexes.add (parseInt (match[1]));

    // Each row of the line table appears in the assembly as: .loc <file> <line> <column> [flags]
    let linesWithCode = new Set();
    let anyLines = false;

    for (let match of result.output.matchAll (/^\s*\.loc\s+(\d+)\s+(\d+)\s/gm))
    {
        let line = parseInt (match[2]);

        if (line == 0)
            continue;

        anyLines = true;

        if (testFileName == undefined)
            linesWithCode.add (firstLine + line);
        else if (testFileIndexes.has (parseInt (match[1])))
            linesWithCode.add (line);
    }

    if (! anyLines)
    {
        testSection.reportUnsupported ("No debug info was generated for this target");
        return;
    }

    let missing = [];

    for (let line of markedLines)
        if (! linesWithCode.has (firstLine + line))
            missing.push ((testFileName ?? "line") + ":" + (firstLine + line) + ": " + sourceLines[line - 1].trim());

    if (missing.length != 0)
    {
        testSection.reportFail ("No line table entry for:\n" + missing.join ("\n"));
        return;
    }

    testSection.reportSuccess();
}


//==============================================================================
/*
    This test builds a processor and renders a given amount of data through it,
    measuring and reporting its performance.

    e.g.
    ## performanceTest ({ frequency:44100, minBlockSize:4, maxBlockSize: 1024, samplesToRender:100000 })
    ## performanceTest ({ frequency:44100, minBlockSize:4, maxBlockSize: 1024, samplesToRender:100000, patch: "testPatch.cmajorpatch" })
*/

function performanceTest (options)
{
    let testSection = getCurrentTestSection();

    if (getEngineName() == "webview")
    {
        testSection.reportUnsupported ("engine type " + getEngineName() + " not supported");
        return;
    }

    let timingInfo = {};
    let engine = buildEngineWithLoadedProgram (testSection, options, timingInfo);

    if (isError (engine, options))
    {
        testSection.reportFail (engine);
        return;
    }

    if (engine.getBuildSettings().optimisationLevel == 0)
    {
        testSection.reportUnsupported ("Test disabled for --O0 as it will take too long");
        return;
    }

    let inputEndpoints = engine.getInputEndpoints();

    for (let i = 0; i < inputEndpoints.length; i++)
        inputEndpoints[i].handle = engine.getEndpointHandle (inputEndpoints[i].endpointID);

    let outputEndpoints = engine.getOutputEndpoints();

    for (let i = 0; i < outputEndpoints.length; i++)
        outputEndpoints[i].handle = engine.getEndpointHandle (outputEndpoints[i].endpointID);

    timingInfo.linkTime = engine.link ();

    if (isError (timingInfo.linkTime, options))
    {
        reportFailOrUnsupported (testSection, timingInfo.linkTime);
        return;
    }

    let totalTime = timingInfo.loadTime  + timingInfo.linkTime;

    if (timingInfo.parseTime != undefined)
    {
        totalTime += timingInfo.parseTime;
        testSection.logMessage ("Parse time: " + Math.round (timingInfo.parseTime * 1000) + " ms");
    }

    testSection.logMessage ("Load time : " + Math.round (timingInfo.loadTime * 1000) + " ms");
    testSection.logMessage ("Link time : " + Math.round (timingInfo.linkTime * 1000) + " ms");
    testSection.logMessage ("Total     : " + Math.round (totalTime * 1000) + " ms");

    let performer = engine.createPerformer();
    let blockSize = options.minBlockSize;
    let inputFrames = [];

    for (let i = 0; i < options.maxBlockSize; i++)
        inputFrames[i] = i / options.maxBlockSize;

    while (blockSize <= options.maxBlockSize)
    {
        let error = performer.setBlockSize (blockSize);

        if (isError (error))
        {
            testSection.reportFail (error);
            return;
        }

        for (let i = 0; i < inputEndpoints.length; i++)
        {
            if (inputEndpoints[i].endpointType == "stream")
                performer.setInputFrames (inputEndpoints[i].handle,
                                          inputFrames.slice (0, blockSize));
        }

        let runtime = performer.calculateRenderPerformance (blockSize, options.samplesToRender);

        if (isError (runtime))
        {
            testSection.reportFail (runtime);
            return;
        }

        let framesPerSec = options.samplesToRender / runtime;
        let utilisation = 100.0 * options.frequency / framesPerSec;

        testSection.logMessage ("Block size " + blockSize + ", runtime " + runtime + ", frames/sec = "
                                 + framesPerSec.toFixed(0) + " utilisation = " + utilisation.toFixed (2));
        blockSize *= 2;
    }

    testSection.reportSuccess();
}

//==============================================================================
/*
    This test takes the filename of a .cmajorpatch and tries to build it, failing
    if there are any errors. It doesn't use any code from the block in the test
    file.

    e.g.
    ## testPatch ("../../../cmajor/examples/patches/Freeverb/Freeverb.cmajorpatch")
*/
function testPatch (file, expectedError)
{
    const testSection = getCurrentTestSection();
    const absolutePath = testSection.getAbsolutePath (file);
    const error = loadAndTestPatch (absolutePath, getDefaultEngineOptions(), 44100, 128);

    let newErrorLine = getErrorReportString (error);

    if (expectedError == null)
    {
        if (newErrorLine.length == 0)
        {
            testSection.reportSuccess();
            return;
        }

        testSection.logMessage (error);
        testSection.reportFail ("unexpected error");
    }
    else
    {
        newErrorLine = newErrorLine.replace (absolutePath, file);

        if (expectedError == newErrorLine)
        {
            testSection.reportSuccess();
            return;
        }

        if (expectedError.length == 0)
        {
            testSection.reportSuccess();
            testSection.logMessage ("Updating error text to '" + newErrorLine + "'");
            testSection.updateTestHeader ("## testPatch (\"" + file + "\", \"" + newErrorLine.replace (/\"/g, "\\\"") + "\")");
        }
        else
        {
            testSection.logMessage (error);
            testSection.reportFail ("error mismatch");

            testSection.logMessage ("Expecting " + expectedError);
            testSection.logMessage ("Got       " + newErrorLine);
        }
    }
}

//==============================================================================
/*
    This test renders a patch in the same way as `cmaj render` does: it plays it
    through a patch player attached to an offline audio device, feeding it blocks
    of audio and the events from a MIDI file. This is the place to test the timing
    of MIDI events, block handling, etc. that happen during rendering.

    The patch is built from the code in the test section (plus any global code), or
    loaded from a .cmajorpatch file if you give a `patch` option. Its first output
    channel is checked in the same way as testProcessor() checks its output: a 1
    means all is well, a 0 is a failure, and a -1 ends the test. The values of any
    other channels on a frame that fails are logged, so a processor can use them to
    say what went wrong.

    Options:
      frames          - the number of frames to render (required)
      sampleRate      - default 44100
      blockSize       - the size of the blocks that the device renders, default 512
      outputChannels  - default 1
      midi            - a MIDI file to play, described as { timeFormat, tempo, events },
                        where timeFormat is the number of ticks per quarter-note (or a
                        negative SMPTE format), tempo is an optional number of
                        microseconds per quarter-note, and events is an array of
                        [tick, [byte0, byte1...]]
      midiFile        - a .mid file to play, relative to the test file, instead of `midi`
      patch           - a .cmajorpatch to render, relative to the test file
      manifest        - extra manifest properties for a patch made from the test code,
                        e.g. { externals: { "Probe::expectedFrames": [0, 512] } }
      engine          - engine options, if not the default ones

    e.g.
    ## testRender ({ frames: 2000, blockSize: 512, midi: { timeFormat: 480, events: [[0, [0x90, 60, 100]]] } })
*/
function testRender (options)
{
    const testSection = getCurrentTestSection();

    if (options?.frames == null)
    {
        testSection.reportFail ("testRender needs a frames option");
        return;
    }

    const renderOptions = {
        sampleRate:     options.sampleRate ?? 44100,
        blockSize:      options.blockSize ?? 512,
        frames:         options.frames,
        outputChannels: options.outputChannels ?? 1,
        engine:         getEngineOptions (options),
        manifest:       options.manifest,
        midi:           options.midi
    };

    if (options.patch != null)
        renderOptions.patch = testSection.getAbsolutePath (options.patch);
    else
        renderOptions.source = testSection.source + testSection.globalSource;

    if (options.midiFile != null)
        renderOptions.midiFile = testSection.getAbsolutePath (options.midiFile);

    const channels = renderPatch (renderOptions);

    if (isError (channels))
    {
        testSection.reportFail (channels);
        return;
    }

    const results = channels[0];
    const maxFailuresToLog = 10;
    let successes = 0, fails = 0;

    for (let frame = 0; frame < results.length; ++frame)
    {
        const value = results[frame];

        if (value < 0)
            break;

        if (value > 0)
        {
            ++successes;
            continue;
        }

        if (++fails <= maxFailuresToLog)
        {
            let message = "Failed at frame " + frame;

            if (channels.length > 1)
                message += ": " + channels.slice (1).map (c => c[frame]).join (", ");

            testSection.logMessage (message);
        }
    }

    if (successes > 0 && fails == 0)
        testSection.reportSuccess();
    else
        testSection.reportFail ("Render test failed" + (fails > maxFailuresToLog ? " (" + fails + " failures)" : ""));
}

//==============================================================================
/*
    This test loads helper files containing input and output data that should
    be fed into a processor. It can also run tests on a patch by specifying a patch
    to build

    e.g.
    ## runScript ({ sampleRate:44100, blockSize:32, samplesToRender:1000, subDir:"foo" })
    ## runScript ({ sampleRate:44100, blockSize:32, samplesToRender:1000, subDir:"foo", patch: "path/to/patch.cmajorpatch" })

*/

function runScript (options)
{
    let testSection = getCurrentTestSection();
    let resetEvery = options.resetEvery;

    if (options.subDir == null)
        options.subDir = ".";

    if (options.maxDiffDb == null)
        options.maxDiffDb = -100;

    let timingInfo = {};

    let engine = buildEngineWithLoadedProgram (testSection, options, timingInfo);

    if (isError (engine, options))
    {
        testSection.reportFail (engine);
        return;
    }

    let inputEndpoints = engine.getInputEndpoints();
    let outputEndpoints = engine.getOutputEndpoints();

    let skipMissingInputs = options.skipMissingInputs || options.skipMissing;
    let skipMissingOutputs = options.skipMissingOutputs || options.skipMissing;

    for (let i = 0; i < inputEndpoints.length; i++)
    {
        inputEndpoints[i].handle = engine.getEndpointHandle (inputEndpoints[i].endpointID);

        if (inputEndpoints[i].endpointType == "stream")
        {
            let expectedStreamFilename = options.subDir + "/" + inputEndpoints[i].endpointID + ".wav";
            let inputData = testSection.readStreamData (expectedStreamFilename);

            if (isError (inputData))
            {
                if (! skipMissingInputs)
                {
                    testSection.reportFail ("Failed to read input stream " + expectedStreamFilename);
                    return;
                }

                inputData.data = Array (options.samplesToRender);
            }

            inputEndpoints[i].frames = inputData;
        }
        else if (inputEndpoints[i].endpointType == "value")
        {
            let expectedStreamFilename = options.subDir + "/" + inputEndpoints[i].endpointID + ".json";
            let inputData = testSection.readEventData (expectedStreamFilename);

            if (isError (inputData))
            {
                if (! skipMissingInputs)
                {
                    testSection.reportFail ("Failed to read input value data " + expectedStreamFilename);
                    return;
                }
            }

            if (! validateInputData (expectedStreamFilename, inputData, testSection, "value"))
                return;

            inputEndpoints[i].values = inputData;
            inputEndpoints[i].nextValue = 0;
        }
        else if (inputEndpoints[i].endpointType == "event")
        {
            let expectedStreamFilename = options.subDir + "/" + inputEndpoints[i].endpointID + ".json";
            let inputData = testSection.readEventData (expectedStreamFilename);

            if (isError (inputData))
            {
                if (inputEndpoints[i].purpose == "midi in")
                {
                    expectedStreamFilename = options.subDir + "/" + inputEndpoints[i].endpointID + ".mid";
                    inputData = testSection.readMidiData (expectedStreamFilename);
                }

                if (isError (inputData))
                {
                    if (! skipMissingInputs)
                    {
                        testSection.reportFail ("Failed to read input event data " + expectedStreamFilename);
                        return;
                    }
                }
            }

            if (! validateInputData (expectedStreamFilename, inputData, testSection, "event"))
                return;

            inputEndpoints[i].events = inputData;
            inputEndpoints[i].nextEvent = 0;
        }
    }

    for (let i = 0; i < outputEndpoints.length; i++)
    {
        outputEndpoints[i].handle = engine.getEndpointHandle (outputEndpoints[i].endpointID);

        if (outputEndpoints[i].endpointType == "stream")
            outputEndpoints[i].frames = { "sampleRate": options.frequency, "frameCount": 0, "data": []};
        else if (outputEndpoints[i].endpointType == "value")
            outputEndpoints[i].values = [];
        else if (outputEndpoints[i].endpointType == "event")
            outputEndpoints[i].events = [];
    }

    timingInfo.linkTime = engine.link();

    if (isError (timingInfo.linkTime, options))
    {
        reportFailOrUnsupported (testSection, timingInfo.linkTime);
        return;
    }

    let performer = engine.createPerformer();

    let outstandingSamples = options.samplesToRender;
    let framesRendered = 0;

    let eventsToApply = [];
    let valuesToApply = [];

    for (let i = 0; i < inputEndpoints.length; i++)
    {
        const input = inputEndpoints[i];

        if (input.purpose == "parameter" && input.annotation.init !== undefined)
        {
            if (input.endpointType == "event")
                eventsToApply.push ({ handle: input.handle,
                                      event: input.annotation.init });
            else
                valuesToApply.push ({ handle: input.handle,
                                      value: input.annotation.init,
                                      frameCount: 0});
        }
    }

    let framesTillReset = resetEvery;

    while (outstandingSamples > 0)
    {
        let samplesThisBlock = (options.blockSize < outstandingSamples) ? options.blockSize : outstandingSamples;

        if (framesTillReset != null)
        {
            if (framesTillReset == 0)
            {
                performer.reset();
                framesTillReset = resetEvery;
            }

            if (samplesThisBlock > framesTillReset)
                samplesThisBlock = framesTillReset;

            framesTillReset -= samplesThisBlock;
        }

        for (let i = 0; i < inputEndpoints.length; i++)
        {
            if (inputEndpoints[i].endpointType == "event")
            {
                let arrayLength = inputEndpoints[i].events.length;

                while (inputEndpoints[i].nextEvent < arrayLength && inputEndpoints[i].events[inputEndpoints[i].nextEvent].frameOffset == framesRendered)
                {
                    eventsToApply.push ({ handle: inputEndpoints[i].handle,
                                          event: inputEndpoints[i].events[inputEndpoints[i].nextEvent].event });

                    inputEndpoints[i].nextEvent++;
                }

                if (inputEndpoints[i].nextEvent < arrayLength)
                {
                    let framesTillNextEvent = inputEndpoints[i].events[inputEndpoints[i].nextEvent].frameOffset - framesRendered;

                    if (framesTillNextEvent < samplesThisBlock)
                        samplesThisBlock = framesTillNextEvent;
                }
            }
            else if (inputEndpoints[i].endpointType == "value")
            {
                let arrayLength = inputEndpoints[i].values.length;

                while (inputEndpoints[i].nextValue < arrayLength && inputEndpoints[i].values[inputEndpoints[i].nextValue].frameOffset == framesRendered)
                {
                    valuesToApply.push ({ handle: inputEndpoints[i].handle,
                                          value: inputEndpoints[i].values[inputEndpoints[i].nextValue].value,
                                          frameCount: inputEndpoints[i].values[inputEndpoints[i].nextValue].framesToReachValue});

                    inputEndpoints[i].nextValue++;
                }

                if (inputEndpoints[i].nextValue < arrayLength)
                {
                    let framesTillNextValue = inputEndpoints[i].values[inputEndpoints[i].nextValue].frameOffset - framesRendered;

                    if (framesTillNextValue < samplesThisBlock)
                        samplesThisBlock = framesTillNextValue;
                }
            }
        }

        let error = performer.setBlockSize (samplesThisBlock);

        if (isError (error))
        {
            testSection.reportFail (error);
            return;
        }

        for (let i = 0; i < eventsToApply.length; i++)
            performer.addInputEvent (eventsToApply[i].handle, eventsToApply[i].event);

        for (let i = 0; i < valuesToApply.length; i++)
            performer.setInputValue (valuesToApply[i].handle, valuesToApply[i].value, valuesToApply[i].frameCount);

        eventsToApply = [];
        valuesToApply = [];

        for (let i = 0; i < inputEndpoints.length; i++)
        {
            if (inputEndpoints[i].endpointType == "stream")
            {
                performer.setInputFrames (inputEndpoints[i].handle,
                                          inputEndpoints[i].frames.data.slice (framesRendered,
                                                                               framesRendered + samplesThisBlock));
            }
        }

        performer.advance();

        for (let i = 0; i < outputEndpoints.length; i++)
        {
            if (outputEndpoints[i].endpointType == "stream")
            {
                let outDataThisBlock = performer.getOutputFrames (outputEndpoints[i].handle);
                Array.prototype.push.apply (outputEndpoints[i].frames.data, outDataThisBlock);
                outputEndpoints[i].frames.frameCount += samplesThisBlock;
            }
            else if (outputEndpoints[i].endpointType == "value")
            {
                let outValue = performer.getOutputValue (outputEndpoints[i].handle);
                let value = { frameOffset: framesRendered,
                              value: outValue};
                outputEndpoints[i].values.push (value);
            }
            else if (outputEndpoints[i].endpointType == "event")
            {
                let outEvents = performer.getOutputEvents (outputEndpoints[i].handle);

                for (let n = 0; n < outEvents.length; n++)
                {
                    outEvents[n].frameOffset += framesRendered;
                    outputEndpoints[i].events.push (outEvents[n]);
                }
            }
        }

        outstandingSamples -= samplesThisBlock;
        framesRendered += samplesThisBlock;
    }

    let overruns = performer.getXRuns();
    let expectedOverruns = 0;

    if (options.expectedOverruns)
        expectedOverruns = options.expectedOverruns;

    if (overruns != expectedOverruns)
    {
        testSection.reportFail ("Expected " + expectedOverruns + " overruns, got " + overruns);
        return;
    }

    for (let i = 0; i < outputEndpoints.length; i++)
    {
        if (outputEndpoints[i].endpointType == "stream")
        {
            let expectedStreamFilename = options.subDir + "/expectedOutput-" + outputEndpoints[i].endpointID + ".wav";

            // testSection.logMessage ("Got output data:" + JSON.stringify (outputEndpoints[i].frames));

            let expectedData = testSection.readStreamData (expectedStreamFilename);

            if (isError (expectedData))
            {
                if (! skipMissingOutputs)
                {
                    testSection.logMessage ("Can't find output file " + expectedStreamFilename + " - write it");
                    testSection.writeStreamData (expectedStreamFilename, outputEndpoints[i].frames);
                }
            }
            else
            {
                // testSection.logMessage ("Got expectedData data:" + JSON.stringify (expectedData));

                let result = streamDataComparison (outputEndpoints[i].frames, expectedData, options.maxDiffDb);

                if (result != null)
                {
                    testSection.reportFail (outputEndpoints[i].endpointID + ": Comparison failed: " + result);
                    return;
                }
            }
        }
        else if (outputEndpoints[i].endpointType == "value")
        {
            let expectedEventFilename = options.subDir + "/expectedOutput-" + outputEndpoints[i].endpointID + ".json";
            let expectedData = testSection.readEventData (expectedEventFilename);

            if (isError (expectedData))
            {
                if (! skipMissingOutputs)
                {
                    testSection.logMessage ("Can't find output file " + expectedEventFilename + " - write it");
                    testSection.writeEventData (expectedEventFilename, (outputEndpoints[i].values));
                }
            }
            else
            {
                let result = eventDataComparison (testSection, outputEndpoints[i].values, expectedData, options.maxDiffDb);

                if (result != null)
                {
                    testSection.reportFail ("Comparison failed: " + result);
                    return;
                }
            }
        }
        else if (outputEndpoints[i].endpointType == "event")
        {
            let expectedEventFilename = options.subDir + "/expectedOutput-" + outputEndpoints[i].endpointID + ".json";
            let expectedData = testSection.readEventData (expectedEventFilename);

            if (isError (expectedData))
            {
                if (! skipMissingOutputs)
                {
                    testSection.logMessage ("Can't find output file " + expectedEventFilename + " - write it");
                    testSection.writeEventData (expectedEventFilename, (outputEndpoints[i].events));
                }
            }
            else
            {
                let result = eventDataComparison (testSection, outputEndpoints[i].events, expectedData, options.maxDiffDb);

                if (result != null)
                {
                    testSection.reportFail (outputEndpoints[i].endpointID + ": Comparison failed: " + result);
                    return;
                }
            }
        }

    }

    if (options.displayTimings)
    {
        let totalTime = timingInfo.loadTime  + timingInfo.linkTime;

        if (timingInfo.parseTime != undefined)
        {
            totalTime += timingInfo.parseTime;
            testSection.logMessage ("Parse time: " + Math.round (timingInfo.parseTime * 1000) + " ms");
        }

        testSection.logMessage ("Load time : " + Math.round (timingInfo.loadTime * 1000) + " ms");
        testSection.logMessage ("Link time : " + Math.round (timingInfo.linkTime * 1000) + " ms");
        testSection.logMessage ("Total     : " + Math.round (totalTime * 1000) + " ms");
    }

    testSection.reportSuccess();
}


//==============================================================================
//==============================================================================
//
// The remainder of this file just consists of helper functions used by the code above
//

function buildEngineWithLoadedProgram (testSection, options, timingInfo, engine)
{
    if (options == undefined)
        options = {};

    if (engine == undefined)
        engine = createEngine (options);

    updateBuildSettings (engine, 44100, 1024, false, options);

    let program;

    if (options.patch != null)
    {
        let patch = new PatchManifest (testSection, new File (testSection.getAbsolutePath (options.patch)));

        if (isError (patch.error))
            return patch.error;

        program = patch.createProgram();

        if (isError (program))
            return program;

        timingInfo.loadTime = engine.load (program, patch.getExternals());

        if (isError (timingInfo.loadTime))
            return timingInfo.loadTime;
    }
    else
    {
        program = new Program();

        let parseResult;

        if (options.sourceTransformer != null)
        {
            let transformer = new SourceTransformer (testSection.getAbsolutePath (options.sourceTransformer));
            let response = transformer.transform ("test.cmajor", testSection.source + testSection.globalSource);

            if (isError (response))
                return response;

            parseResult = program.parse (response);
        }
        else
        {
            parseResult = parseTestSource (program, testSection, engine);
        }

        if (isError (parseResult, options))
            return parseResult;

        timingInfo.parseTime = parseResult;

        let externalFilename = options.subDir + "/externals.json";
        let externalData = testSection.readEventData (externalFilename);

        timingInfo.loadTime = engine.load (program, externalData);

        if (isError (timingInfo.loadTime, options))
            return timingInfo.loadTime;
    }

    return engine;
}


/*  Parses the test section's code into the program, wrapped in the given prefix and suffix,
    followed by the file's global source.

    When the engine builds with debug symbols, each piece of code is parsed under the name
    of the file it came from, padded with empty lines so that its line numbers are those of
    that file, so that a debugger can put breakpoints on the lines of a .cmajtest file.
    Otherwise it's all parsed as one anonymous chunk, so that error locations are relative
    to the start of the test section, as expectError() needs them to be.
*/
function parseTestSource (program, testSection, engine, prefix, suffix)
{
    prefix = prefix ?? "";
    suffix = suffix ?? "";

    if (! engine.getBuildSettings().debugSymbols
         || testSection.filename == undefined
         || testSection.globalSourceChunks == undefined)
        return program.parse (prefix + testSection.source + suffix + testSection.globalSource);

    let result = program.parse ("\n".repeat (testSection.lineNum) + prefix + testSection.source + suffix,
                                testSection.filename);

    for (let chunk of testSection.globalSourceChunks)
    {
        if (isError (result))
            return result;

        let chunkResult = program.parse ("\n".repeat (chunk.linesBefore) + chunk.source, chunk.filename);
        result = (typeof chunkResult == "number") ? result + chunkResult : chunkResult;
    }

    return result;
}

/*
    A test's own engine options are laid over the command-line defaults rather than
    replacing them, so that settings it doesn't mention (e.g. --cmajorIncludePath,
    --overrideCompiler) still apply. Its own values, including any platform-specific
    sub-objects, take precedence.
*/
function getEngineOptions (options)
{
    const defaultOptions = getDefaultEngineOptions();

    if (options?.engine == null)
        return defaultOptions;

    return Object.assign ({}, defaultOptions, options.engine);
}

function createEngine (options)
{
    return new Engine (getEngineOptions (options));
}

function updateBuildSettings (engine, defaultFrequency, defaultBlockSize, ignoreWarnings, options)
{
    let buildSettings = engine.getBuildSettings();

    buildSettings.frequency      = defaultFrequency;
    buildSettings.maxBlockSize   = defaultBlockSize;
    buildSettings.ignoreWarnings = ignoreWarnings;

    if (options)
    {
        if (options.maxFrequency !== undefined)       buildSettings.maxFrequency = options.maxFrequency;
        if (options.frequency !== undefined)          buildSettings.frequency = options.frequency;
        if (options.eventBufferSize !== undefined)    buildSettings.eventBufferSize = options.eventBufferSize;
        if (options.maxStateSize !== undefined)       buildSettings.maxStateSize = options.maxStateSize;
        if (options.maxStackSize !== undefined)       buildSettings.maxStackSize = options.maxStackSize;
        if (options.sessionID !== undefined)          buildSettings.sessionID = options.sessionID;
        if (options.optimisationLevel !== undefined)  buildSettings.optimisationLevel = options.optimisationLevel;
        if (options.mainProcessor !== undefined)      buildSettings.mainProcessor = options.mainProcessor;
        if (options.maxBlockSize !== undefined)       buildSettings.maxBlockSize = options.maxBlockSize;
    }

    engine.setBuildSettings (buildSettings);
}

function getErrorReportString (error)
{
    if (! isErrorOrWarning (error))
        return "";

    if (Array.isArray (error))
    {
        let locationLines = [];

        for (let i = 0; i < error.length; ++i)
            locationLines.push (error[i].fullDescription);

        return locationLines.join (" //// ");
    }

    if (error.fullDescription != null)
        return error.fullDescription;
}

// helper function to get a list of suitable boolean test functions
// from a Program object
function findTestFunctions (program)
{
    let result = [];
    let syntaxTree = program.getSyntaxTree ("tests");

    if (syntaxTree && syntaxTree.name == "tests")
    {
        for (let i = 0; i < syntaxTree.functions.length; ++i)
        {
            const func = syntaxTree.functions[i];

            if (func.returnType.OBJECT == "PrimitiveType"
                 && func.returnType.type == "boolean"
                 && func.parameters.length == 0)
            {
                result.push (func.name);
            }
        }
    }

    return result;
}

function streamDataCompareValue (comparisonStats, expectedValue, actualValue, frame, channel)
{
    if (Math.abs (expectedValue) > comparisonStats.maxValue)
        comparisonStats.maxValue = Math.abs (expectedValue);

    let diff = Math.abs (expectedValue - actualValue);

    if (diff > comparisonStats.maxDiff)
    {
        comparisonStats.maxDiff = diff;
        comparisonStats.diffFrame = frame;
        comparisonStats.diffChannel = channel;
    }
}

function streamDataComparison (data, expectedData, maxDiffDb)
{
    if (data.sampleRate != expectedData.sampleRate)
        return "Sample rate mismatch - expected " + expectedData.sampleRate + ", got " + data.sampleRate;

    if (data.frameCount != expectedData.frameCount)
        return "Frame count mismatch - expected " + expectedData.frameCount + ", got " + data.frameCount;

    let comparisonStats = { "maxDiff": 0, "maxValue":0, "diffFrame":0, "diffChannel":0 };

    for (let i = 0; i < expectedData.frameCount; i++)
    {
        let expectedFrame = expectedData.data[i];
        let dataFrame = data.data[i];

        // Convert all data to be array based to simplify vector<1> and primitive stream comparison
        if (expectedFrame.length == null)
            expectedFrame = [ expectedFrame ];

        if (dataFrame.length == null)
            dataFrame = [ dataFrame ];

        if (expectedFrame.length != dataFrame.length)
            return "Channel count mimatch at frame " + i + ", expected " + expectedFrame.length + ", got " + dataFrame.length;

        for (let channel = 0; channel < expectedFrame.length; channel++)
            streamDataCompareValue (comparisonStats, expectedFrame[channel], dataFrame[channel], i, channel);
    }

    let diffDb = 20.0 * Math.log10 (comparisonStats.maxDiff / comparisonStats.maxValue);

    if (diffDb > maxDiffDb)
        return "Max db diff exceeded: diff of " + diffDb + " detected. maxDiffDb allowed:" + maxDiffDb + ", maxDiff:" + comparisonStats.maxDiff + ", maxValue:" + comparisonStats.maxValue + ", diffFrame:" + comparisonStats.diffFrame + ", diffChannel:" + comparisonStats.diffChannel;

    return null;
}

function removeObjNameValues (data)
{
    delete data["_objectName"];

    for (let key in data)
        if (typeof data[key] == "object")
            removeObjNameValues (data[key]);
}

// Check that expected and actual match. These values can be any javascript type. All values should
// match, and float values should be within maxDiff of each other
function compareValues (expected, actual, maxDiffDb)
{
    // Check for strict equality first (handles primitives and references)
    if (expected === actual)
        return true;

    // Handle null/undefined cases
    if (expected == null || actual == null)
        return false;

    // Get the types
    const expectedType = typeof expected;
    const actualType = typeof actual;

    // Types must match
    if (expectedType !== actualType)
        return false;

    // Handle numbers with tolerance
    if (expectedType === "number")
    {
        if (! isFinite (expected) || ! isFinite (actual))
            return expected === actual; // Handle NaN, Infinity cases with strict equality

        let diffDb = 20.0 * Math.log10 (Math.abs (expected - actual));

        return diffDb <= maxDiffDb;
    }

    // Handle strings
    if (expectedType === "string")
        return expected === actual;

    // Handle arrays
    if (Array.isArray (expected))
    {
        if (! Array.isArray (actual))
            return false;

        if (expected.length !== actual.length)
            return false;

        for (let i = 0; i < expected.length; i++)
        {
            if (! compareValues (expected[i], actual[i], maxDiffDb))
                return false;
        }

        return true;
    }

    // Handle objects
    if (expectedType === "object")
    {
        if (Array.isArray (actual))
            return false;

        const expectedKeys = Object.keys (expected);
        const actualKeys = Object.keys (actual);

        if (expectedKeys.length !== actualKeys.length)
            return false;

        for (let key of expectedKeys)
        {
            if (! (key in actual))
                return false;

            if (! compareValues (expected[key], actual[key], maxDiffDb))
                return false;
        }

        return true;
    }

    // For other types (boolean, function, symbol), use strict equality
    return expected === actual;
}

function eventDataComparison (testSection, data, expectedData, maxDiff)
{
    if (data.length != expectedData.length)
        return "Different number of events - expected " + expectedData.length + ", got " + data.length;

    removeObjNameValues (data);
    removeObjNameValues (expectedData);

    for (let i = 0; i < data.length; i++)
    {
        if (data[i].frameOffset != expectedData[i].frameOffset)
            return "Event " + i + " has different frame offset - expected " + expectedData[i].frameOffset + ", got " + data[i].frameOffset;

        // Handle support for value or event which occur in value/event json
        if ('value' in data[i] || 'value' in expectedData[i])
        {
            if (! compareValues (expectedData[i].value, data[i].value, maxDiff))
            {
                var expectedValue = JSON.stringify (expectedData[i].value);
                var dataValue = JSON.stringify (data[i].value);

                return "Event " + i + " has different value data - expected " + expectedValue + ", got " + dataValue + " maxDiff:" + maxDiff;
            }
        }

        if ('event' in data[i] || 'event' in expectedData[i])
        {
            if (! compareValues (expectedData[i].event, data[i].event, maxDiff))
            {
                var expectedEvent = JSON.stringify (expectedData[i].event);
                var dataEvent = JSON.stringify (data[i].event);

                return "Event " + i + " has different event data - expected " + expectedEvent + ", got " + dataEvent + " maxDiff:" + maxDiff;
            }
        }
    }

    return null;
}

// helper function to valid input data for event or value inputs
function validateInputData (inputName, inputData, testSection, type)
{
    for (let i = 0; i < inputData.length; i++)
    {
        if (inputData[i].frameOffset == undefined)
        {
            testSection.reportFail (inputName + ": Failed validation, missing frameOffset attribute for item " + i);
            return false;
        }

        if (type == "value")
        {
            if (inputData[i].value == undefined)
            {
                testSection.reportFail (inputName + ": Failed validation, missing event attribute for item " + i);
                return false;
            }

            if (inputData[i].framesToReachValue == undefined)
            {
                testSection.reportFail (inputName + ": Failed validation, missing framesToReachValue attribute for item " + i);
                return false;
            }
        }
    }

    return true;
}
