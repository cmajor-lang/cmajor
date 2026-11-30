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
//  This code may be used under either a GPLv3 or commercial
//  license: see LICENSE.md for more details.

/*
    The TX81Z's 128 factory preset voices, shared by the worker (which loads them into the
    patch when a program change arrives) and the GUI.

    As on the hardware, they're in four banks of 32, A-D, and are named "A01" to "D32". MIDI
    program changes 1-128 select A01-D32 in order. (The hardware also has a fifth bank, I, for
    the user's own voices, which this patch doesn't have.)

    The voices are kept in the TX81Z's own units, as they are in its voice data, and
    getProgramParameterValues() converts them to the patch's parameters. Only the settings
    that the patch has an equivalent for are here: it has no LFOs, detune, keyboard level
    scaling, EG shift, pseudo-reverb, mono mode, pitch-bend range or controller settings,
    so the voices that rely on those will sound different from the hardware.

    C15, "LatelyBass", is the patch's initial voice, so its settings match the init values
    in TX81Z.cmajor.
*/

export const bankNames = ["A", "B", "C", "D"];
export const voicesPerBank = 32;
export const numPrograms = bankNames.length * voicesPerBank;

/** The program the patch starts with: C15, LatelyBass. */
export const initialProgramNumber = getProgramNumber (2, 14);

//==============================================================================
/** Program numbers run from 1 to numPrograms. */
export function isValidProgramNumber (programNumber)
{
    return Number.isInteger (programNumber) && programNumber >= 1 && programNumber <= numPrograms;
}

/** Returns the program number of a voice, given its bank index (0 for A) and its index in
    the bank (0 for the first voice).
*/
export function getProgramNumber (bankIndex, voiceIndex)
{
    return bankIndex * voicesPerBank + voiceIndex + 1;
}

/** Returns the index of a program's bank, 0 for A. */
export function getBankIndex (programNumber)
{
    return Math.floor ((programNumber - 1) / voicesPerBank);
}

/** Moves by delta programs, wrapping round from the last program to the first and vice versa. */
export function getProgramNumberAfterStep (programNumber, delta)
{
    const index = isValidProgramNumber (programNumber) ? programNumber - 1 : 0;
    return ((index + delta) % numPrograms + numPrograms) % numPrograms + 1;
}

/** Returns the voice's name as the TX81Z shows it, e.g. "C15", or undefined if there's no such program. */
export function getProgramLabel (programNumber)
{
    if (! isValidProgramNumber (programNumber))
        return undefined;

    const voiceIndex = (programNumber - 1) % voicesPerBank;
    return bankNames[getBankIndex (programNumber)] + String (voiceIndex + 1).padStart (2, "0");
}

export function getProgramName (programNumber)
{
    return factoryVoices[programNumber - 1]?.name;
}

//==============================================================================
/*  An operator's frequency in ratio mode.

    The TX81Z's tone generator chip (the YM2414, or OPZ) sets an operator's frequency with
    a multiple (0.5, or 1 to 15), a fine adjustment that adds sixteenths to the multiple,
    and a coarse detune of 0, +600, +781 or +950 cents. The voice's 64 coarse settings are
    those multiples and detunes sorted by the ratio they give (0.50, 0.71, 0.78, 0.87,
    1.00, 1.41 ... 25.95), so this table gives the coarse settings that use each detune,
    in order of multiple.

    The ratios that the hardware's display shows for these are rounded, and slightly
    inexact, so they can differ from these by up to 0.08.
*/
const coarseSettingsForEachDetune =
[
    [ 0,  4,  8, 10, 13, 16, 19, 22, 25, 28, 31, 34, 36, 40, 42, 45 ],
    [ 1,  5,  9, 14, 18, 23, 26, 30, 35, 39, 43, 46, 49, 52, 55, 58 ],
    [ 2,  6, 11, 15, 20, 24, 29, 33, 38, 44, 48, 50, 53, 56, 59, 61 ],
    [ 3,  7, 12, 17, 21, 27, 32, 37, 41, 47, 51, 54, 57, 60, 62, 63 ],
];

const coarseDetuneCents = [0, 600, 781, 950];

export function getFrequencyRatio (coarse, fine)
{
    for (let detune = 0; detune < coarseSettingsForEachDetune.length; ++detune)
    {
        const index = coarseSettingsForEachDetune[detune].indexOf (coarse);

        if (index >= 0)
        {
            // With a multiple of 0.5, only fine settings 0-7 have an effect
            const multiple = index === 0 ? 0.5 + Math.min (fine, 7) / 16
                                         : index + fine / 16;

            return multiple * Math.pow (2, coarseDetuneCents[detune] / 1200);
        }
    }

    return 1;
}

/*  An operator's frequency in fixed mode, in Hz.

    This is 8-255 Hz in steps of 1 Hz, scaled up by the range: the coarse setting gives
    the steps of 16 Hz (ignoring its bottom two bits), and the fine setting the 1 Hz ones.
    Each range doubles it, so the highest range gives 1024-32640 Hz in steps of 128 Hz.
*/
export function getFixedFrequency (coarse, fine, range)
{
    return Math.max (8, 16 * (coarse >> 2) + fine) * Math.pow (2, range);
}

//==============================================================================
/** Returns an object mapping every one of the patch's voice parameter endpoint IDs to the
    value it should have for this program, or undefined if there's no such program. (The
    master volume isn't part of a voice, so it's left alone.)
*/
export function getProgramParameterValues (programNumber)
{
    const voice = factoryVoices[programNumber - 1];

    if (! voice)
        return undefined;

    const values =
    {
        pitchOffsetIn:  voice.transpose,
        algorithmIn:    voice.algorithm,
    };

    voice.operators.forEach (([wave, out, fix, rng, crs, fin, ar, d1r, d1l, d2r, rr, kvs, rs], index) =>
    {
        const op = "osc" + (index + 1);

        // The patch adds the fixed frequency to the one that follows the keyboard, so a
        // fixed-frequency operator has a ratio of zero, and the others no fixed frequency
        values[op + "WaveshapeIn"]       = wave;
        values[op + "LevelIn"]           = out;
        values[op + "FixedIn"]           = fix ? getFixedFrequency (crs, fin, rng) : 0;
        values[op + "FreqMultiplierIn"]  = fix ? 0 : getFrequencyRatio (crs, fin);

        // The TX81Z only has feedback on OP4
        values[op + "FeedbackIn"]        = index === 3 ? voice.feedback : 0;
        values[op + "AttackRateIn"]      = ar;
        values[op + "DecayRate1In"]      = d1r;
        values[op + "DecayLevelIn"]      = d1l;
        values[op + "DecayRate2In"]      = d2r;
        values[op + "ReleaseRateIn"]     = rr;
        values[op + "KVSIn"]             = kvs;
        values[op + "RateScalingIn"]     = rs;
    });

    return values;
}

/** Sends all of a program's parameter values to the patch. */
export function sendProgramToPatchConnection (patchConnection, programNumber)
{
    const values = getProgramParameterValues (programNumber);

    if (values)
        for (const [endpointID, value] of Object.entries (values))
            patchConnection.sendEventOrValue (endpointID, value);
}

//==============================================================================
// The voices, from the TX81Z's voice data for its ROM banks A-D.
//
// BEGIN FACTORY VOICES
// (generated from sysex dumps of the four banks, so best not edited by hand)
//
// Each operator row, in the order OP1-OP4:
//
//   wave  waveform, W1-W8          fix   1 for a fixed frequency     fin   fine frequency, 0-15
//   out   output level, 0-99       rng   fixed frequency range, 0-7  ar, d1r, d1l, d2r, rr: the EG
//   crs   coarse frequency, 0-63   kvs   key velocity sensitivity    rs    rate scaling, 0-3

const factoryVoices =
[
    //==============================================================================
    // Bank A

    //             wave, out, fix, rng, crs, fin,  ar, d1r, d1l, d2r,  rr, kvs,  rs
    { name: "GrandPiano", algorithm: 3, feedback: 7, transpose: -12,    // A01
      operators: [[   1,  99,   0,   0,   4,   0,  31,   8,  13,   3,   6,   1,   2 ],
                  [   1,  77,   0,   0,  13,   0,  31,   7,  12,   3,   6,   4,   1 ],
                  [   2,  74,   0,   0,  22,   0,  24,   5,   0,   3,   6,   1,   3 ],
                  [   1,  77,   0,   0,   4,   0,  29,   4,   0,  12,   6,   1,   1 ] ] },

    { name: "Uprt piano", algorithm: 3, feedback: 7, transpose: 0,      // A02
      operators: [[   1,  99,   0,   0,   4,   0,  19,   2,  12,   1,   4,   5,   3 ],
                  [   1,  89,   0,   0,   4,   0,  19,   2,  12,   1,   4,   3,   2 ],
                  [   1,  74,   0,   0,  16,   0,  19,   2,  12,   1,   4,   3,   3 ],
                  [   1,  65,   0,   0,  16,   0,  19,   2,  12,   1,   4,   4,   3 ] ] },

    { name: "Deep Grd", algorithm: 3, feedback: 6, transpose: 0,        // A03
      operators: [[   1,  99,   0,   0,   4,   0,  20,   8,  12,   1,   5,   3,   2 ],
                  [   1,  91,   0,   0,   0,   0,  22,   1,  12,   1,   5,   3,   2 ],
                  [   1,  54,   0,   0,  16,   0,  24,   5,   0,   1,   3,   4,   1 ],
                  [   1,  71,   0,   0,   4,   0,  24,   1,   0,   1,   3,   3,   1 ] ] },

    { name: "HonkeyTonk", algorithm: 1, feedback: 4, transpose: -7,     // A04
      operators: [[   1,  99,   0,   0,   3,   6,  20,   8,  12,   1,   5,   3,   2 ],
                  [   1,  78,   0,   0,   5,   1,  22,   3,  12,   1,   4,   2,   2 ],
                  [   1,  61,   0,   0,  29,  11,  24,  27,  13,   4,   3,   3,   1 ],
                  [   5,  48,   0,   0,  23,   2,  24,   1,   0,   1,   3,   2,   1 ] ] },

    { name: "Elec Grand", algorithm: 3, feedback: 7, transpose: -12,    // A05
      operators: [[   1,  99,   0,   0,   4,   0,  28,  30,  15,   6,   6,   3,   2 ],
                  [   1,  82,   0,   0,  10,   0,  31,   4,  14,   2,   5,   2,   0 ],
                  [   1,  66,   0,   0,  16,   0,  31,   5,  13,   4,   5,   2,   0 ],
                  [   1,  68,   0,   0,   4,   0,  31,   8,  13,   3,   5,   2,   1 ] ] },

    { name: "Fuzz Piano", algorithm: 3, feedback: 3, transpose: -12,    // A06
      operators: [[   7,  99,   0,   0,   4,   0,  31,   7,  13,   4,  10,   3,   0 ],
                  [   6,  81,   0,   0,   4,   0,  31,  11,  15,   0,  11,   7,   0 ],
                  [   5,  71,   0,   0,  42,   0,  31,   9,  10,   4,   9,   7,   0 ],
                  [   8,  99,   1,   0,  21,   0,  31,  17,   0,  11,  15,   4,   2 ] ] },

    { name: "SkoolPiano", algorithm: 3, feedback: 7, transpose: -12,    // A07
      operators: [[   1,  97,   0,   0,   4,   0,  26,   7,  13,   3,   6,   1,   2 ],
                  [   1,  78,   0,   0,  13,   0,  22,   1,  12,   3,   4,   4,   2 ],
                  [   1,  68,   0,   0,  22,   0,  24,   4,   0,   3,   3,   1,   3 ],
                  [   1,  72,   0,   0,   4,   0,  29,   1,   0,   4,   3,   1,   1 ] ] },

    { name: "Thump Pno", algorithm: 3, feedback: 2, transpose: -12,     // A08
      operators: [[   1,  99,   0,   0,   4,   0,  31,   9,  12,   7,   7,   3,   1 ],
                  [   2,  85,   0,   0,   4,   0,  31,  11,  15,   4,   4,   2,   2 ],
                  [   1,  69,   0,   0,  16,   0,  31,   9,  14,   4,   9,   2,   2 ],
                  [   1,  65,   0,   0,   5,   0,  31,  17,   0,  11,  15,   3,   2 ] ] },

    { name: "LoTine81Z", algorithm: 5, feedback: 7, transpose: -19,     // A09
      operators: [[   1,  99,   0,   0,   5,   1,  31,  12,  14,   3,   7,   3,   2 ],
                  [   1,  86,   0,   0,   5,   1,  31,   4,  13,   3,   4,   4,   2 ],
                  [   2,  96,   0,   0,   4,   8,  31,  15,  12,   8,  13,   3,   1 ],
                  [   8,  53,   0,   0,  55,  15,  31,   9,  12,   9,  15,   2,   2 ] ] },

    { name: "HiTine81Z", algorithm: 5, feedback: 7, transpose: -7,      // A10
      operators: [[   1,  99,   0,   0,   5,   1,  31,   8,  14,   4,   7,   3,   2 ],
                  [   1,  86,   0,   0,   5,   1,  31,  18,  14,   2,   4,   4,   2 ],
                  [   2,  96,   0,   0,   4,   8,  31,  12,  12,   8,  13,   3,   1 ],
                  [   8,  61,   0,   0,  53,  15,  31,  13,  12,   9,  15,   2,   2 ] ] },

    { name: "ElectroPno", algorithm: 5, feedback: 0, transpose: -12,    // A11
      operators: [[   1,  99,   0,   0,   4,   0,  24,   4,  13,   3,   6,   3,   2 ],
                  [   1,  84,   0,   0,   4,   0,  31,   4,  13,   3,   4,   3,   2 ],
                  [   1,  99,   0,   0,   4,   0,  31,  13,  12,   8,   7,   4,   1 ],
                  [   1,  54,   0,   0,  42,   0,  31,   6,  12,   4,   7,   4,   2 ] ] },

    { name: "NewElectro", algorithm: 5, feedback: 6, transpose: 0,      // A12
      operators: [[   1,  99,   0,   0,   4,   0,  31,  18,  14,   6,   8,   4,   1 ],
                  [   1,  90,   0,   0,   4,   0,  31,  15,  14,   5,  11,   2,   1 ],
                  [   1,  96,   0,   0,   4,   0,  31,  18,  14,   6,   8,   3,   0 ],
                  [   1,  41,   0,   0,  45,   0,  31,  14,   9,  15,  14,   3,   0 ] ] },

    { name: "DynomiteEP", algorithm: 5, feedback: 6, transpose: 0,      // A13
      operators: [[   1,  99,   0,   0,   4,   0,  31,  18,  15,   6,   8,   2,   0 ],
                  [   1,  90,   0,   0,   0,   0,  31,  15,  15,   5,   7,   3,   0 ],
                  [   1,  99,   0,   0,   4,   0,  31,  18,  13,   6,   8,   3,   0 ],
                  [   8,  67,   0,   0,  45,   0,  31,  14,   9,  15,  14,   3,   1 ] ] },

    { name: "DynoWurlie", algorithm: 5, feedback: 7, transpose: -12,    // A14
      operators: [[   1,  99,   0,   0,   4,   0,  31,   4,  14,   3,   7,   2,   2 ],
                  [   1,  82,   0,   0,  13,   0,  22,   7,  11,   3,   7,   3,   2 ],
                  [   1,  92,   1,   1,  60,  15,  31,  19,   8,   8,   6,   2,   1 ],
                  [   8,  78,   1,   3,  37,   0,  31,  28,  10,   4,   7,   3,   3 ] ] },

    { name: "Wood Piano", algorithm: 5, feedback: 6, transpose: 12,     // A15
      operators: [[   1,  99,   0,   0,   0,   0,  31,   9,   0,   0,   8,   3,   1 ],
                  [   1,  80,   0,   0,   4,   0,  31,   5,  15,   7,   8,   4,   1 ],
                  [   1,  99,   0,   0,   0,   0,  31,   9,   0,   0,   8,   4,   1 ],
                  [   1,  77,   0,   0,   4,   0,  31,  12,   3,   7,   8,   4,   0 ] ] },

    { name: "Reed Piano", algorithm: 4, feedback: 7, transpose: -12,    // A16
      operators: [[   1,  99,   0,   0,   4,   0,  31,   9,  14,   2,   7,   3,   2 ],
                  [   1,  66,   0,   0,   4,   0,  31,  31,  15,   0,   9,   3,   2 ],
                  [   4,  87,   0,   0,   8,   0,  31,   6,  13,   7,  10,   3,   2 ],
                  [   1,  39,   0,   0,   8,   3,  31,  13,  12,  16,  13,   4,   2 ] ] },

    { name: "PercOrgan", algorithm: 8, feedback: 3, transpose: 0,       // A17
      operators: [[   1,  95,   0,   0,   0,   0,  31,  31,  15,   0,  10,   0,   1 ],
                  [   1,  95,   0,   0,   4,   0,  31,  31,  15,   0,  10,   0,   0 ],
                  [   1,  99,   0,   0,   5,   1,  31,  31,  15,   0,  10,   0,   0 ],
                  [   1,  95,   0,   0,  10,   0,  31,  11,   8,   1,  11,   0,   1 ] ] },

    { name: "16 8 4 2 F", algorithm: 8, feedback: 0, transpose: -12,    // A18
      operators: [[   1,  90,   0,   0,   4,   0,  31,  31,  15,   0,  15,   0,   0 ],
                  [   1,  90,   0,   0,   8,   0,  31,  31,  15,   0,  15,   0,   0 ],
                  [   1,  90,   0,   0,  13,   0,  31,  31,  15,   0,  15,   0,   0 ],
                  [   1,  90,   0,   0,  25,   0,  31,  31,  15,   0,  15,   0,   0 ] ] },

    { name: "PumpOrgan", algorithm: 1, feedback: 7, transpose: -7,      // A19
      operators: [[   2,  90,   0,   0,   4,   8,  13,  31,  15,   0,   9,   0,   0 ],
                  [   4,  80,   0,   0,   5,   1,  31,  31,  15,   0,   5,   0,   0 ],
                  [   2,  35,   0,   0,   4,   8,  31,  31,  15,   0,   5,   0,   0 ],
                  [   3,  77,   0,   0,  23,   5,  31,  31,  15,   0,   6,   0,   0 ] ] },

    { name: "<6 Tease>", algorithm: 7, feedback: 7, transpose: -12,     // A20
      operators: [[   1,  99,   0,   0,   4,   0,  31,   0,  15,   0,  10,   0,   0 ],
                  [   1,  99,   0,   0,   8,   0,  31,   0,  15,   0,  10,   0,   0 ],
                  [   1,  94,   0,   0,  13,   0,  31,   0,  15,   0,  10,   0,   0 ],
                  [   1,  63,   0,   0,  13,   0,  31,   0,  15,   0,  10,   0,   0 ] ] },

    { name: "Farcheeza", algorithm: 8, feedback: 7, transpose: -12,     // A21
      operators: [[   2,  99,   0,   0,   4,   0,  31,   0,  15,   0,  11,   0,   0 ],
                  [   6,  99,   0,   0,   8,   0,  31,   0,  15,   0,  11,   0,   0 ],
                  [   6,  99,   0,   0,  13,   0,  31,   0,  15,   0,  11,   0,   0 ],
                  [   5,  90,   0,   0,  19,   0,  31,   0,  15,   0,  11,   0,   0 ] ] },

    { name: "Small Pipe", algorithm: 8, feedback: 0, transpose: 0,      // A22
      operators: [[   1,  99,   0,   0,   0,   0,  23,   0,  15,   0,  10,   0,   0 ],
                  [   1,  87,   0,   0,  13,   0,  17,   0,  15,   0,  10,   0,   0 ],
                  [   1,  88,   0,   0,   4,   0,  23,   0,  15,   0,  10,   0,   0 ],
                  [   1,  75,   0,   0,  25,   0,  22,   0,  15,   0,  10,   0,   0 ] ] },

    { name: "Big Church", algorithm: 5, feedback: 7, transpose: -12,    // A23
      operators: [[   1,  99,   0,   0,   0,   0,  12,   0,  15,   0,   5,   0,   2 ],
                  [   8,  97,   0,   0,   0,   0,  24,   0,  15,   0,   5,   2,   2 ],
                  [   4,  99,   0,   0,   8,   0,  15,   0,  15,   0,   8,   0,   2 ],
                  [   1,  71,   0,   0,  31,   0,  22,   0,  15,   0,  10,   1,   0 ] ] },

    { name: "AnalogOrgn", algorithm: 5, feedback: 0, transpose: -19,    // A24
      operators: [[   1,  95,   0,   0,   4,   8,  30,   1,  13,   0,  15,   0,   0 ],
                  [   1,  87,   0,   0,   4,   8,  31,  28,  13,   0,  15,   0,   0 ],
                  [   1,  95,   0,   0,   5,   1,  30,   1,  13,   0,  15,   0,   0 ],
                  [   1,  87,   0,   0,   5,   1,  31,  27,  13,   0,  15,   0,   0 ] ] },

    { name: "Thin Clav", algorithm: 3, feedback: 0, transpose: 0,       // A25
      operators: [[   1,  99,   0,   0,   8,   0,  31,   7,  13,   8,  12,   2,   1 ],
                  [   3,  88,   0,   0,   0,   0,  31,   8,  14,   7,   5,   2,   1 ],
                  [   2,  70,   0,   0,  16,   0,  31,   6,  15,   4,   6,   3,   1 ],
                  [   8,  73,   0,   0,  19,   0,  31,  11,   9,   7,  15,   4,   2 ] ] },

    { name: "EZ Clav", algorithm: 1, feedback: 6, transpose: 0,         // A26
      operators: [[   2,  99,   0,   0,   4,   0,  31,  20,  14,   8,  12,   2,   1 ],
                  [   1,  73,   0,   0,   0,   0,  31,   9,  15,   8,   5,   2,   0 ],
                  [   1,  70,   0,   0,  16,   0,  31,  18,  15,   5,   6,   3,   0 ],
                  [   1,  66,   0,   0,  45,   0,  31,  11,   9,   8,  15,   4,   2 ] ] },

    { name: "Fuzz Clavi", algorithm: 4, feedback: 6, transpose: 0,      // A27
      operators: [[   1,  99,   0,   0,  10,   0,  30,  28,  12,   5,   9,   1,   2 ],
                  [   1,  97,   0,   0,   0,   0,  30,  27,  13,   1,   9,   4,   0 ],
                  [   1,  77,   0,   0,  13,   0,  29,   1,   0,   1,  12,   2,   2 ],
                  [   1,  86,   0,   0,  36,   0,  30,  28,  12,   5,   9,   1,   2 ] ] },

    { name: "LiteHarpsi", algorithm: 3, feedback: 6, transpose: 0,      // A28
      operators: [[   4,  93,   0,   0,  13,   0,  31,  30,  13,   6,   7,   0,   2 ],
                  [   1,  76,   0,   0,   4,   0,  31,  19,  15,   1,   1,   1,   0 ],
                  [   2,  77,   0,   0,  25,   0,  31,  31,  15,   1,   9,   1,   2 ],
                  [   1,  84,   0,   0,   4,   0,  31,  29,  12,   0,   1,   0,   3 ] ] },

    { name: "RichHarpsi", algorithm: 5, feedback: 3, transpose: 0,      // A29
      operators: [[   1,  86,   0,   0,  13,   0,  23,   8,  12,   6,   5,   0,   2 ],
                  [   1,  93,   0,   0,   0,   0,  15,  16,  13,   0,   1,   0,   3 ],
                  [   1,  94,   0,   0,   4,   0,  23,   8,  12,   6,   5,   0,   2 ],
                  [   1,  91,   0,   0,  10,   0,  26,  19,  13,   0,   1,   0,   2 ] ] },

    { name: "Celeste", algorithm: 5, feedback: 0, transpose: 12,        // A30
      operators: [[   1,  99,   0,   0,   4,   0,  31,  13,   1,   0,   4,   3,   0 ],
                  [   1,  70,   0,   0,  22,   0,  31,  16,   1,   0,   6,   4,   1 ],
                  [   1,  99,   0,   0,   4,   0,  31,  10,   1,   0,   6,   2,   1 ],
                  [   1,  82,   0,   0,   7,   0,  25,  28,   1,   0,   6,   4,   1 ] ] },

    { name: "BriteCelst", algorithm: 5, feedback: 0, transpose: 5,      // A31
      operators: [[   1,  99,   0,   0,   4,   8,  31,  11,  14,   9,   5,   3,   1 ],
                  [   3,  80,   0,   0,  31,   6,  31,  12,   1,   0,   6,   4,   1 ],
                  [   1,  99,   0,   0,   5,   1,  31,  11,  14,   9,   5,   2,   1 ],
                  [   3,  80,   0,   0,  32,   0,  31,  12,   1,   0,   6,   4,   1 ] ] },

    { name: "Squeezebox", algorithm: 2, feedback: 7, transpose: 0,      // A32
      operators: [[   1,  90,   0,   0,   4,   0,  14,  31,  15,   0,  10,   1,   0 ],
                  [   1,  73,   0,   0,  13,   0,  31,   4,  15,   0,   5,   1,   0 ],
                  [   1,  70,   0,   0,   8,   0,  31,  11,  15,   0,  10,   1,   0 ],
                  [   1,  74,   0,   0,  10,   0,  16,   6,  14,   0,   5,   1,   0 ] ] },

    //==============================================================================
    // Bank B

    //             wave, out, fix, rng, crs, fin,  ar, d1r, d1l, d2r,  rr, kvs,  rs
    { name: "Trumpet81Z", algorithm: 3, feedback: 7, transpose: 0,      // B01
      operators: [[   1,  93,   0,   0,   4,   0,  18,  31,  15,   0,   8,   2,   1 ],
                  [   6,  75,   0,   0,   4,   0,  14,  31,  15,   0,   8,   2,   0 ],
                  [   6,  54,   0,   0,   9,   1,  15,  26,  13,  11,   8,   3,   0 ],
                  [   1,  81,   0,   0,   4,   0,  15,  31,  15,   4,   8,   2,   1 ] ] },

    { name: "Full Brass", algorithm: 6, feedback: 7, transpose: -12,    // B02
      operators: [[   1,  99,   0,   0,   4,   0,  17,  31,  15,   0,   8,   2,   0 ],
                  [   4,  99,   0,   0,   4,   0,  15,  31,  15,   9,   9,   2,   0 ],
                  [   1,  99,   0,   0,   4,   0,  16,  31,  15,   0,   8,   2,   0 ],
                  [   1,  79,   0,   0,   4,   0,  15,  31,  15,   8,   9,   3,   0 ] ] },

    { name: "Flugelhorn", algorithm: 3, feedback: 7, transpose: 0,      // B03
      operators: [[   1,  94,   0,   0,   4,   0,  16,  31,  15,   0,   9,   2,   1 ],
                  [   1,  63,   0,   0,   4,   0,  15,  31,  15,   0,   8,   2,   0 ],
                  [   1,  68,   0,   0,  11,   0,  31,  15,   0,   0,   8,   3,   0 ],
                  [   1,  74,   0,   0,   4,   0,  12,   5,   0,   0,   8,   2,   1 ] ] },

    { name: "ChorusBras", algorithm: 5, feedback: 7, transpose: -19,    // B04
      operators: [[   4,  99,   0,   0,   4,   8,  14,  18,  15,   0,   8,   2,   0 ],
                  [   4,  87,   0,   0,   4,   8,  14,   8,  13,   0,   9,   2,   0 ],
                  [   1,  99,   0,   0,   5,   1,  14,  18,  15,   0,   8,   2,   0 ],
                  [   1,  78,   0,   0,   5,   1,  14,   8,  13,   0,   6,   2,   0 ] ] },

    { name: "FrenchHorn", algorithm: 2, feedback: 7, transpose: -12,    // B05
      operators: [[   1,  97,   0,   0,   4,   0,  12,  31,  15,   0,   6,   2,   1 ],
                  [   1,  67,   0,   0,   4,   0,  14,  31,  15,   0,   6,   2,   0 ],
                  [   1,  59,   0,   0,  11,   0,  31,  14,   0,   0,   6,   3,   0 ],
                  [   1,  71,   0,   0,   4,   0,   8,   5,   0,   0,   6,   2,   1 ] ] },

    { name: "AtackBrass", algorithm: 5, feedback: 6, transpose: -7,     // B06
      operators: [[   1,  99,   0,   0,   4,   8,  16,   5,  14,   0,   7,   4,   1 ],
                  [   4,  91,   0,   0,   4,   8,  15,  14,  14,   0,   8,   1,   0 ],
                  [   1,  97,   0,   0,   5,   1,  16,  31,  15,   0,   9,   4,   0 ],
                  [   1,  83,   0,   0,   5,   1,  15,  31,  15,   4,   7,   2,   1 ] ] },

    { name: "SpitBoneBC", algorithm: 3, feedback: 7, transpose: -12,    // B07
      operators: [[   1,  99,   0,   0,   4,   0,  15,  31,  15,   0,   9,   2,   1 ],
                  [   1,  70,   0,   0,   4,   0,  16,  31,  15,   0,   8,   2,   0 ],
                  [   1,  72,   0,   0,  11,   0,  31,  15,   6,   0,   8,   3,   0 ],
                  [   1,  82,   0,   0,   4,   0,  12,   5,  14,   0,   8,   2,   1 ] ] },

    { name: "Horns BC", algorithm: 6, feedback: 7, transpose: -19,      // B08
      operators: [[   1,  96,   0,   0,   4,   8,  16,  31,  15,   0,   9,   2,   0 ],
                  [   1,  82,   0,   0,   5,   1,  15,  31,  15,   0,   8,   2,   0 ],
                  [   1,  99,   0,   0,   4,   8,  17,  31,  15,   0,   9,   3,   0 ],
                  [   1,  81,   0,   0,   4,   8,  14,   9,  14,   0,   7,   2,   0 ] ] },

    { name: "MelloTenor", algorithm: 3, feedback: 7, transpose: -12,    // B09
      operators: [[   3,  99,   0,   0,   8,   0,  16,  31,  15,   0,  10,   2,   1 ],
                  [   4,  80,   0,   0,   4,   0,  15,  31,  15,   0,   3,   2,   1 ],
                  [   2,  68,   0,   0,  34,   0,  16,  14,  12,   0,   8,   3,   2 ],
                  [   4,  76,   0,   0,   4,   0,  17,   4,  14,   0,   6,   1,   1 ] ] },

    { name: "RaspAlto", algorithm: 3, feedback: 7, transpose: 12,       // B10
      operators: [[   3,  99,   0,   0,   4,   0,  16,  31,  15,   0,   9,   2,   1 ],
                  [   3,  81,   0,   0,   0,   0,  17,  31,  15,   0,   8,   3,   0 ],
                  [   6,  43,   0,   0,  22,   4,  17,   9,  13,   0,   8,   2,   0 ],
                  [   2,  74,   0,   0,   0,   0,  16,  31,  15,   0,   8,   2,   0 ] ] },

    { name: "Flute", algorithm: 4, feedback: 7, transpose: 12,          // B11
      operators: [[   1,  90,   0,   0,   4,   0,  15,  31,  15,   0,   9,   2,   1 ],
                  [   1,  71,   0,   0,   4,   0,  25,  31,  15,   0,   7,   3,   0 ],
                  [   1,  58,   0,   0,   4,   0,  18,  25,  15,   0,   1,   2,   0 ],
                  [   4,  73,   0,   0,   7,   0,  16,  22,   7,   0,   6,   2,   0 ] ] },

    { name: "Pan Floot", algorithm: 3, feedback: 0, transpose: 0,       // B12
      operators: [[   1,  95,   0,   0,   4,   0,  16,  31,  15,   0,   8,   2,   1 ],
                  [   1,  64,   0,   0,   8,   0,  31,  20,  14,   0,   5,   2,   2 ],
                  [   3,  80,   0,   0,  18,   0,  25,  20,   6,   0,   6,   3,   0 ],
                  [   1,  66,   0,   0,  13,   0,  27,  18,  13,   0,   9,   2,   1 ] ] },

    { name: "Bassoon", algorithm: 1, feedback: 7, transpose: -12,       // B13
      operators: [[   1,  91,   0,   0,   8,   0,  15,  31,  15,   0,   9,   2,   0 ],
                  [   1,  78,   0,   0,   0,   0,  25,  31,  15,   0,   7,   2,   0 ],
                  [   1,  75,   0,   0,   4,   0,  16,  31,  15,   0,   1,   2,   0 ],
                  [   1,  68,   0,   0,   0,   0,  16,  23,  15,   0,   6,   1,   0 ] ] },

    { name: "Oboe", algorithm: 3, feedback: 0, transpose: 12,           // B14
      operators: [[   1,  89,   0,   0,   8,   0,  15,  26,  14,   0,  10,   3,   1 ],
                  [   2,  91,   0,   0,   0,   0,  18,  20,  14,   0,   5,   1,   0 ],
                  [   3,  75,   0,   0,   8,   0,  16,  10,  13,   0,   6,   2,   3 ],
                  [   3,  81,   0,   0,   0,   0,  16,  18,  13,   0,   9,   1,   0 ] ] },

    { name: "Clarinet", algorithm: 3, feedback: 0, transpose: -12,      // B15
      operators: [[   1,  89,   0,   0,   4,   0,  17,  31,  15,   0,   9,   2,   1 ],
                  [   3,  72,   0,   0,   8,   0,  14,  20,  14,   0,   5,   2,   1 ],
                  [   3,  86,   0,   0,  10,   0,  19,  17,  11,   0,   6,   3,   1 ],
                  [   1,  81,   0,   0,   8,   0,  18,   2,  14,   0,   9,   2,   1 ] ] },

    { name: "Harmonica", algorithm: 1, feedback: 0, transpose: 0,       // B16
      operators: [[   2,  99,   0,   0,  10,   0,  13,  11,  14,   1,   9,   3,   2 ],
                  [   6,  79,   0,   0,   4,   0,  12,  11,  14,   2,   3,   1,   2 ],
                  [   6,  75,   0,   0,  10,   0,  12,  14,  13,   2,   8,   2,   3 ],
                  [   6,  62,   0,   0,   4,   0,  16,   9,  13,   2,   6,   1,   2 ] ] },

    { name: "DoubleBass", algorithm: 3, feedback: 6, transpose: -12,    // B17
      operators: [[   1,  99,   0,   0,   4,   0,  10,  10,  15,   0,   5,   1,   1 ],
                  [   1,  86,   0,   0,  10,   0,  13,   5,  14,   0,   6,   1,   1 ],
                  [   1,  71,   0,   0,  27,   3,  18,   7,   9,   0,   6,   2,   1 ],
                  [   2,  78,   0,   0,   4,   0,  28,   2,  14,   0,   4,   0,   0 ] ] },

    { name: "BowCello", algorithm: 3, feedback: 5, transpose: -12,      // B18
      operators: [[   1,  99,   0,   0,   4,   0,  12,  10,  15,   0,   6,   1,   1 ],
                  [   2,  82,   0,   0,   4,   0,  13,  10,  14,   0,   6,   1,   1 ],
                  [   2,  73,   0,   0,  16,   0,  18,  11,   9,   0,   8,   2,   1 ],
                  [   1,  80,   0,   0,   4,   0,  28,   9,  14,   0,   6,   0,   0 ] ] },

    { name: "BoxCello", algorithm: 3, feedback: 6, transpose: -12,      // B19
      operators: [[   1,  99,   0,   0,   8,   0,  11,  10,  15,   0,   5,   1,   2 ],
                  [   5,  58,   0,   0,   8,   0,  21,   9,  13,   3,   4,   1,   0 ],
                  [   1,  81,   0,   0,  22,   0,  17,  16,   9,   0,  11,   2,   0 ],
                  [   2,  72,   0,   0,   4,   0,  28,   4,  14,   0,   6,   0,   0 ] ] },

    { name: "SoloViolin", algorithm: 3, feedback: 7, transpose: -12,    // B20
      operators: [[   1,  99,   0,   0,   8,   0,  11,  10,  15,   0,   6,   2,   2 ],
                  [   6,  59,   0,   0,  13,   0,  25,  11,  15,   6,   6,   2,   0 ],
                  [   1,  75,   0,   0,  53,   0,  28,  17,   7,  16,  13,   3,   0 ],
                  [   1,  78,   0,   0,   8,   0,  27,   5,  14,   0,   7,   1,   0 ] ] },

    { name: "HiString 1", algorithm: 5, feedback: 7, transpose: -19,    // B21
      operators: [[   2,  99,   0,   0,  10,   0,  10,  31,  15,   0,   5,   1,   0 ],
                  [   4,  81,   0,   0,  10,   0,  10,   7,  15,   0,   4,   2,   0 ],
                  [   4,  99,   0,   0,   9,   2,   8,  31,  15,   0,   5,   1,   0 ],
                  [   1,  73,   0,   0,   9,   2,  11,   4,  15,   0,   4,   2,   0 ] ] },

    { name: "LowString", algorithm: 5, feedback: 7, transpose: -19,     // B22
      operators: [[   2,  99,   0,   0,   4,   8,   8,  31,  15,   0,   5,   1,   0 ],
                  [   4,  85,   0,   0,   4,   8,  10,   7,  15,   0,   4,   2,   0 ],
                  [   4,  99,   0,   0,   9,   2,   9,  31,  15,   0,   5,   1,   0 ],
                  [   1,  73,   0,   0,   5,   1,  11,   4,  15,   0,   4,   2,   0 ] ] },

    { name: "Pizzicato", algorithm: 2, feedback: 7, transpose: 0,       // B23
      operators: [[   1,  99,   0,   0,   4,   0,  31,  16,   0,   0,   6,   1,   0 ],
                  [   1,  84,   0,   0,   4,   0,  31,  31,  12,   0,   7,   1,   0 ],
                  [   4,  91,   0,   0,   4,   0,  31,  13,   0,   0,   8,   1,   0 ],
                  [   1,  97,   0,   0,   4,   0,  27,  24,  10,  21,  15,   1,   0 ] ] },

    { name: "Harp", algorithm: 3, feedback: 7, transpose: 5,            // B24
      operators: [[   1,  99,   0,   0,   4,   8,  31,  17,  15,   7,   4,   2,   2 ],
                  [   3,  66,   0,   0,   5,   1,  31,  14,   9,   8,   7,   2,   1 ],
                  [   1,  60,   0,   0,  19,   0,  24,  19,  12,  13,   9,   2,   1 ],
                  [   1,  59,   1,   0,  20,   0,  16,  19,  10,  15,   4,   3,   2 ] ] },

    { name: "ReverbStrg", algorithm: 5, feedback: 7, transpose: -19,    // B25
      operators: [[   4,  99,   0,   0,  10,   0,   9,  31,  15,   0,   5,   1,   0 ],
                  [   3,  73,   0,   0,   4,   8,  10,   7,  15,   0,   4,   1,   0 ],
                  [   4,  99,   0,   0,   9,   2,   9,  31,  15,   0,   5,   1,   0 ],
                  [   4,  73,   0,   0,   5,   1,  11,   4,  15,   0,   4,   1,   0 ] ] },

    { name: "SynString", algorithm: 3, feedback: 7, transpose: -12,     // B26
      operators: [[   2,  92,   0,   0,   8,   0,  26,  10,  15,   0,   5,   1,   2 ],
                  [   4,  58,   0,   0,   8,   0,  31,   9,  15,   3,   2,   1,   0 ],
                  [   1,  68,   0,   0,   8,   0,  31,   0,  15,   0,  11,   2,   0 ],
                  [   1,  68,   0,   0,   4,   0,  31,   4,  15,   0,   2,   0,   0 ] ] },

    { name: "Voices", algorithm: 4, feedback: 7, transpose: -7,         // B27
      operators: [[   1,  99,   0,   0,   4,   8,  14,   0,  15,   1,   6,   3,   0 ],
                  [   1,  64,   0,   0,   5,   1,  11,   2,  15,   3,   1,   0,   0 ],
                  [   1,  53,   0,   0,   3,   6,  15,   2,  15,   4,   1,   0,   0 ],
                  [   1,  57,   0,   0,  32,   1,  31,   0,  15,   0,   4,   0,   0 ] ] },

    { name: "HarmoPad", algorithm: 5, feedback: 0, transpose: -19,      // B28
      operators: [[   4,  99,   0,   7,   4,   8,  11,  31,  15,   0,   4,   1,   1 ],
                  [   5,  79,   0,   0,   4,   8,  10,  31,  15,   2,   5,   3,   0 ],
                  [   4,  99,   0,   0,   5,   1,  11,  31,  15,   0,   4,   1,   1 ],
                  [   5,  77,   0,   4,   5,   1,  10,  31,  15,   2,   5,   3,   0 ] ] },

    { name: "FanfarTpts", algorithm: 5, feedback: 7, transpose: -7,     // B29
      operators: [[   5,  99,   0,   0,   4,   8,  15,   8,  15,   4,   5,   3,   0 ],
                  [   4,  82,   0,   0,   4,   8,  12,   8,  15,   7,   5,   0,   0 ],
                  [   1,  99,   0,   0,   4,   8,  15,   7,  14,   3,   7,   3,   0 ],
                  [   1,  72,   0,   6,   5,   1,  31,   6,  15,   6,   4,   0,   0 ] ] },

    { name: "HiString 2", algorithm: 5, feedback: 7, transpose: -19,    // B30
      operators: [[   2,  99,   0,   0,  10,   0,  20,  31,  15,   0,   5,   1,   0 ],
                  [   4,  81,   0,   0,  10,   0,  25,   7,  15,   0,   4,   2,   0 ],
                  [   4,  99,   0,   0,   9,   2,  21,  31,  15,   0,   5,   1,   0 ],
                  [   1,  73,   0,   0,   9,   2,  23,   4,  15,   0,   4,   2,   0 ] ] },

    { name: "PercFlute", algorithm: 4, feedback: 0, transpose: -19,     // B31
      operators: [[   1,  99,   0,   0,   4,   8,  16,   8,  14,   0,   6,   2,   1 ],
                  [   1,  71,   0,   0,  10,   0,  31,  25,  13,   0,   1,   2,   0 ],
                  [   1,  93,   0,   0,   9,   2,  31,  20,  11,   9,   9,   2,   0 ],
                  [   1,  85,   0,   0,  19,   0,  31,  23,  13,  17,  10,   2,   1 ] ] },

    { name: "BreathOrgn", algorithm: 5, feedback: 7, transpose: -7,     // B32
      operators: [[   2,  99,   0,   0,   4,   8,  13,  31,  15,   0,   5,   2,   0 ],
                  [   6,  31,   0,   5,  60,   0,  13,   7,  12,   0,   1,   2,   0 ],
                  [   2,  99,   0,   0,   5,   1,  13,  31,  15,   0,   5,   2,   0 ],
                  [   4,  44,   0,   4,  61,   0,  13,  11,  12,   0,   1,   2,   0 ] ] },

    //==============================================================================
    // Bank C

    //             wave, out, fix, rng, crs, fin,  ar, d1r, d1l, d2r,  rr, kvs,  rs
    { name: "NylonGuit", algorithm: 1, feedback: 5, transpose: -12,     // C01
      operators: [[   1,  97,   0,   0,   4,   0,  31,  18,  15,   8,   8,   3,   1 ],
                  [   1,  71,   0,   0,  10,   0,  28,   6,   0,   0,   8,   2,   0 ],
                  [   1,  77,   0,   0,  10,   0,  31,  10,   0,   0,   9,   2,   1 ],
                  [   1,  81,   0,   0,  25,   0,  31,   9,   0,   0,   6,   2,   1 ] ] },

    { name: "Guitar #1", algorithm: 4, feedback: 7, transpose: 0,       // C02
      operators: [[   1,  98,   0,   0,   4,   0,  31,  19,  14,   7,   8,   4,   1 ],
                  [   1,  91,   0,   0,   0,   0,  31,  15,  15,   4,  15,   3,   0 ],
                  [   1,  85,   0,   0,   0,   0,  31,  18,  14,   6,  12,   3,   2 ],
                  [   1,  72,   0,   0,  45,   0,  31,  14,  15,  14,  15,   3,   0 ] ] },

    { name: "TwelveStrg", algorithm: 4, feedback: 7, transpose: 0,      // C03
      operators: [[   1,  99,   0,   0,   4,   0,  31,  19,  14,   7,   9,   4,   1 ],
                  [   4,  99,   0,   0,   7,   7,  31,  31,  11,   5,  11,   3,   1 ],
                  [   1,  99,   0,   0,   0,   0,  31,  15,  15,   6,  11,   3,   2 ],
                  [   1,  66,   0,   0,  36,   0,  31,  13,   8,   8,  10,   3,   0 ] ] },

    { name: "Funky Pick", algorithm: 3, feedback: 7, transpose: 0,      // C04
      operators: [[   1,  99,   0,   0,   4,   0,  31,  15,   7,  17,   9,   4,   0 ],
                  [   1,  82,   0,   0,   0,   0,  31,  12,   5,   5,  11,   3,   1 ],
                  [   1,  99,   0,   0,  10,   0,  31,  25,   5,   6,  11,   3,   2 ],
                  [   4,  99,   0,   0,  16,   0,  31,  25,   3,   8,  10,   3,   3 ] ] },

    { name: "AllThatJaz", algorithm: 1, feedback: 7, transpose: -12,    // C05
      operators: [[   1,  99,   0,   0,   4,   0,  31,  18,  15,   8,   8,   5,   1 ],
                  [   2,  67,   0,   0,  10,   0,  28,   6,   7,   0,   4,   1,   0 ],
                  [   4,  69,   0,   0,  10,   0,  31,  10,   6,   0,   2,   0,   1 ],
                  [   4,  72,   0,   0,  28,   0,  31,   9,  12,   0,   6,   4,   1 ] ] },

    { name: "HeavyMetal", algorithm: 3, feedback: 7, transpose: 0,      // C06
      operators: [[   1,  92,   0,   0,   4,   0,  31,  15,  15,   0,   8,   0,   0 ],
                  [   2,  76,   0,   0,  13,   0,  31,   3,  15,   0,   2,   1,   0 ],
                  [   2,  91,   0,   0,  10,   0,  21,   5,  15,   4,   3,   0,   0 ],
                  [   1,  88,   0,   0,   0,   0,  31,   8,  15,   0,   3,   1,   0 ] ] },

    { name: "Old Banjo", algorithm: 3, feedback: 5, transpose: 0,       // C07
      operators: [[   1,  99,   0,   0,  10,   0,  31,  13,   9,  11,   6,   3,   2 ],
                  [   2,  92,   0,   0,   4,   0,  31,  11,  15,   3,   1,   0,   3 ],
                  [   1,  69,   0,   0,  25,   0,  31,  27,  12,   8,   1,   2,   3 ],
                  [   1,  95,   0,   0,   4,   0,  30,  23,  12,   0,   4,   1,   2 ] ] },

    { name: "Zither", algorithm: 1, feedback: 6, transpose: -12,        // C08
      operators: [[   1,  99,   0,   0,   4,   0,  31,  24,  15,   6,   8,   2,   0 ],
                  [   1,  81,   0,   0,   4,   0,  31,  31,  15,   0,   3,   1,   0 ],
                  [   1,  54,   0,   0,   8,   0,  31,  12,  10,   3,  10,   1,   0 ],
                  [   4,  87,   0,   0,  16,   0,  31,  11,  13,   6,  10,   1,   1 ] ] },

    { name: "ElecBass 1", algorithm: 3, feedback: 7, transpose: -12,    // C09
      operators: [[   1,  99,   0,   0,   4,   0,  31,   9,   9,   0,   9,   1,   0 ],
                  [   1,  67,   0,   0,   0,   0,  31,   1,   0,   0,   8,   0,   2 ],
                  [   1,  70,   0,   0,  28,   0,  31,   9,  12,   6,   8,   7,   3 ],
                  [   1,  61,   0,   0,  10,   0,  31,   1,   4,   0,   8,   3,   3 ] ] },

    { name: "SqncrBass", algorithm: 4, feedback: 7, transpose: -12,     // C10
      operators: [[   1,  99,   0,   0,   4,   0,  31,  19,  14,   6,   8,   4,   1 ],
                  [   8,  93,   0,   0,   0,   0,  31,  15,  14,   5,  11,   3,   1 ],
                  [   1,  96,   0,   0,   0,   0,  31,  19,  11,   6,   8,   3,   2 ],
                  [   7,  75,   0,   3,  37,   0,  31,  15,   8,  15,  14,   3,   0 ] ] },

    { name: "SynFunkBas", algorithm: 4, feedback: 7, transpose: -12,    // C11
      operators: [[   1,  99,   0,   0,   4,   0,  31,  19,  15,   6,   8,   4,   0 ],
                  [   1,  99,   0,   0,   0,   0,  31,  15,  14,   5,  14,   3,   1 ],
                  [   8,  99,   0,   0,   0,   0,  31,  19,  13,   6,   5,   3,   0 ],
                  [   7,  70,   1,   5,  29,  12,  31,  15,   9,  15,  14,   3,   2 ] ] },

    { name: "ElecBass 2", algorithm: 3, feedback: 7, transpose: -12,    // C12
      operators: [[   1,  99,   0,   0,   0,   0,  31,   6,   2,   0,   8,   2,   0 ],
                  [   2,  77,   0,   0,   0,   0,  31,   6,   2,   0,   7,   0,   0 ],
                  [   1,  82,   0,   0,   4,   0,  31,  10,   2,   0,  15,   3,   2 ],
                  [   2,  75,   0,   0,  40,   0,  31,  14,   2,   0,  15,   3,   2 ] ] },

    { name: "AnalogBass", algorithm: 3, feedback: 7, transpose: -12,    // C13
      operators: [[   2,  99,   0,   0,   0,   0,  31,  31,  15,   0,  12,   2,   0 ],
                  [   1,  83,   0,   0,   0,   0,  31,   9,  10,   0,   9,   1,   0 ],
                  [   1,  74,   0,   0,   0,   0,  31,  12,  11,   0,  10,   1,   0 ],
                  [   1,  81,   0,   0,   4,   0,  31,  13,  12,   0,   8,   3,   1 ] ] },

    { name: "Jaco Bass", algorithm: 1, feedback: 7, transpose: -12,     // C14
      operators: [[   1,  99,   0,   0,   0,   0,  17,   8,  11,   0,   8,   1,   0 ],
                  [   1,  80,   0,   0,   0,   0,  16,  11,  12,   0,   8,   0,   1 ],
                  [   1,  81,   0,   0,   0,   0,  21,  11,  11,  15,   8,   1,   1 ],
                  [   7,  67,   0,   0,   4,   0,   7,   2,  15,   0,   8,   0,   0 ] ] },

    { name: "LatelyBass", algorithm: 2, feedback: 7, transpose: -12,    // C15
      operators: [[   1,  99,   0,   0,   0,   0,  31,   9,   0,   0,   8,   0,   1 ],
                  [   1,  74,   0,   0,   0,   0,  31,   9,   0,   0,   8,   1,   1 ],
                  [   5,  71,   0,   0,   4,   0,  31,  17,   0,   0,   8,   1,   1 ],
                  [   1,  79,   0,   2,   4,   0,  31,  16,   3,   7,   8,   3,   0 ] ] },

    { name: "MonophBass", algorithm: 3, feedback: 7, transpose: -12,    // C16
      operators: [[   1,  99,   0,   0,   4,   0,  31,   9,  15,   0,   9,   1,   0 ],
                  [   1,  70,   0,   0,   0,   0,  31,   1,   7,   0,   8,   0,   2 ],
                  [   6,  74,   0,   0,   4,   0,  31,   9,  15,   6,   8,   7,   3 ],
                  [   1,  67,   0,   0,  10,   0,  31,   1,  10,   0,   8,   3,   3 ] ] },

    { name: "StadiumSol", algorithm: 3, feedback: 7, transpose: 0,      // C17
      operators: [[   1,  92,   0,   0,   4,   0,  30,  15,  15,   0,   9,   0,   0 ],
                  [   2,  72,   0,   0,  13,   0,  31,   3,  15,   0,   2,   1,   0 ],
                  [   2,  60,   0,   0,  42,   0,  31,   5,  15,   4,   3,   0,   0 ],
                  [   1,  78,   0,   0,   0,   0,  31,   8,  15,   0,   3,   1,   0 ] ] },

    { name: "TrumptSolo", algorithm: 4, feedback: 7, transpose: -7,     // C18
      operators: [[   1,  99,   0,   0,   4,   8,  19,  31,  15,   1,   8,   2,   0 ],
                  [   2,  93,   0,   0,   5,   1,  15,  31,  15,   3,  10,   1,   0 ],
                  [   1,  54,   0,   0,   3,   6,  17,  14,   9,   6,  10,   0,   0 ],
                  [   7,  58,   0,   0,  11,   1,  19,   0,  15,   0,   4,   0,   0 ] ] },

    { name: "BCSexyPhon", algorithm: 3, feedback: 7, transpose: 0,      // C19
      operators: [[   1,  99,   0,   0,   8,   0,  16,  31,  15,   0,  10,   3,   1 ],
                  [   1,  75,   0,   0,   4,   0,  29,  31,  15,   0,   3,   1,   1 ],
                  [   1,  70,   0,   0,  39,   0,  29,  15,  10,   0,   8,   1,   1 ],
                  [   1,  81,   0,   0,   4,   0,  29,   4,  14,   0,   6,   1,   1 ] ] },

    { name: "Lyrisyn", algorithm: 1, feedback: 6, transpose: 0,         // C20
      operators: [[   1,  99,   0,   0,   4,   0,  16,  31,  15,   0,  10,   2,   0 ],
                  [   1,  81,   0,   0,   4,   0,  31,   4,  15,   0,   5,   1,   0 ],
                  [   1,  53,   0,   0,   8,   0,  31,  11,  15,   0,  10,   1,   0 ],
                  [   2,  80,   0,   0,  10,   0,  16,   6,  14,   0,   5,   1,   0 ] ] },

    { name: "WarmSquare", algorithm: 5, feedback: 6, transpose: -19,    // C21
      operators: [[   1,  99,   0,   0,   5,   1,  22,  14,  15,   0,   7,   2,   0 ],
                  [   6,  80,   0,   0,   5,   1,  31,  14,  15,   0,   3,   1,   0 ],
                  [   1,  99,   0,   0,   3,   6,  18,  14,  15,   0,   7,   2,   0 ],
                  [   3,  79,   0,   0,   3,   6,  31,   6,  15,   0,   3,   1,   0 ] ] },

    { name: "Sync Lead", algorithm: 3, feedback: 7, transpose: 0,       // C22
      operators: [[   1,  92,   0,   0,  10,   0,  16,  31,  15,   0,  11,   0,   1 ],
                  [   5,  92,   0,   0,   0,   0,  31,  20,   8,   0,   5,   0,   0 ],
                  [   1,  83,   0,   0,   9,   2,  31,  17,  12,   0,   6,   0,   0 ],
                  [   8,  81,   0,   0,   0,   0,  19,  18,  13,   0,   9,   0,   1 ] ] },

    { name: "MellowSqar", algorithm: 5, feedback: 6, transpose: -19,    // C23
      operators: [[   1,  99,   0,   0,   4,   8,  20,  14,  15,   0,   7,   1,   0 ],
                  [   1,  85,   0,   0,  10,   0,  31,  14,  15,   0,   3,   2,   0 ],
                  [   1,  99,   0,   0,   5,   1,  21,  18,  15,   0,   7,   1,   0 ],
                  [   1,  79,   0,   0,   9,   2,  31,   6,  15,   0,   3,   2,   0 ] ] },

    { name: "Jazz Flute", algorithm: 4, feedback: 7, transpose: 0,      // C24
      operators: [[   1,  99,   0,   0,   4,   0,  15,  31,  15,   0,  11,   2,   1 ],
                  [   1,  81,   0,   0,   4,   0,  31,  20,  14,   0,   5,   1,   0 ],
                  [   1,  77,   0,   0,   8,   0,  31,  20,   1,   0,  15,   1,   0 ],
                  [   1,  99,   0,   0,  63,   0,  19,  30,  14,   0,   9,   0,   1 ] ] },

    { name: "HeavyLead", algorithm: 1, feedback: 6, transpose: 0,       // C25
      operators: [[   1,  90,   0,   0,   0,   0,  31,  31,  15,   0,  15,   0,   0 ],
                  [   2,  80,   0,   0,   0,   0,  31,  31,  15,   0,  15,   0,   0 ],
                  [   5,  78,   0,   0,   0,   0,  31,  12,  13,   0,  15,   0,   0 ],
                  [   1,  77,   0,   0,   4,   0,  17,   6,  10,   8,  15,   0,   0 ] ] },

    { name: "Java Jive", algorithm: 5, feedback: 7, transpose: 0,       // C26
      operators: [[   1,  99,   0,   0,   4,   0,  26,  31,  15,  14,   6,   2,   0 ],
                  [   1,  86,   0,   0,  17,   0,  21,  20,  12,   9,   4,   2,   1 ],
                  [   1,  99,   0,   0,   4,   0,  27,  31,  15,  15,   7,   1,   0 ],
                  [   1,  80,   0,   0,  24,   0,  21,  19,  13,  13,   3,   2,   1 ] ] },

    { name: "Xylophone", algorithm: 3, feedback: 5, transpose: 0,       // C27
      operators: [[   1,  99,   0,   0,   4,   0,  31,  31,  15,  15,   7,   2,   0 ],
                  [   7,  86,   0,   0,  16,   0,  31,  23,   5,  16,   5,   1,   2 ],
                  [   1,  99,   0,   0,   4,   0,  31,  31,  15,  18,   7,   1,   0 ],
                  [   1,  90,   0,   0,   8,   0,  31,  22,   5,   0,   9,   1,   0 ] ] },

    { name: "GreatVibes", algorithm: 8, feedback: 0, transpose: -12,    // C28
      operators: [[   1,  99,   0,   0,   4,   0,  31,  20,  13,   7,   7,   3,   0 ],
                  [   1,  99,   0,   0,  42,   0,  31,  16,   0,  21,   6,   3,   1 ],
                  [   1,  99,   0,   0,  13,   0,  31,  20,  13,  11,   7,   3,   0 ],
                  [   1,  99,   0,   0,   4,   0,  31,  20,  13,   7,   7,   3,   0 ] ] },

    { name: "Sitar", algorithm: 4, feedback: 7, transpose: 0,           // C29
      operators: [[   2,  95,   0,   0,   8,   0,  31,   5,   7,   8,   1,   1,   3 ],
                  [   2,  75,   0,   0,   8,   0,  31,   6,   5,   3,   1,   0,   2 ],
                  [   1,  94,   0,   0,   4,   0,  31,   6,   7,   4,   1,   0,   2 ],
                  [   1,  71,   0,   0,   4,   0,  23,  14,  14,   9,   1,   0,   3 ] ] },

    { name: "Bell Pad", algorithm: 7, feedback: 7, transpose: 5,        // C30
      operators: [[   6,  99,   0,   0,   3,   6,  21,   8,  15,   4,   5,   3,   0 ],
                  [   6,  99,   0,   0,   5,   1,  31,   8,  15,   7,   7,   0,   0 ],
                  [   1,  92,   0,   0,   0,   4,  14,   7,  15,   2,   7,   3,   0 ],
                  [   4,  67,   0,   6,  28,   0,  18,  11,   7,  15,   4,   0,   0 ] ] },

    { name: "PlasticHit", algorithm: 4, feedback: 0, transpose: -12,    // C31
      operators: [[   5,  99,   0,   7,   4,   0,  31,  11,  11,   3,   6,   2,   2 ],
                  [   6,  97,   0,   0,   4,   0,  31,  18,   6,   4,  10,   4,   2 ],
                  [   6,  94,   0,   0,   4,   0,  31,  15,  11,   3,   5,   2,   2 ],
                  [   4,  91,   0,   0,  48,   0,  31,  20,   4,  14,   7,   4,   2 ] ] },

    { name: "DigiAnnie", algorithm: 2, feedback: 7, transpose: -12,     // C32
      operators: [[   1,  97,   0,   0,   4,   0,  31,  31,  15,   8,   6,   2,   2 ],
                  [   1,  69,   0,   0,   4,   0,  31,  17,  13,   2,   5,   2,   0 ],
                  [   1,  63,   0,   0,  31,   0,  31,  19,  13,  14,   5,   1,   0 ],
                  [   1,  83,   0,   0,  10,   0,  31,  12,  12,   5,   5,   2,   1 ] ] },

    //==============================================================================
    // Bank D

    //             wave, out, fix, rng, crs, fin,  ar, d1r, d1l, d2r,  rr, kvs,  rs
    { name: "BaadBreath", algorithm: 7, feedback: 7, transpose: -7,     // D01
      operators: [[   5,  99,   0,   0,   3,   6,  14,   8,  15,   4,   5,   3,   0 ],
                  [   4,  99,   0,   0,   4,   8,  11,   8,  15,   7,   7,   0,   0 ],
                  [   1,  59,   0,   0,   5,   1,  15,   5,  15,   3,   7,   0,   0 ],
                  [   4,  99,   0,   6,  60,   0,  31,   0,  15,   0,   4,   0,   0 ] ] },

    { name: "VocalNuts", algorithm: 3, feedback: 7, transpose: -1,      // D02
      operators: [[   2,  99,   0,   0,   4,   0,  20,  17,   0,  13,  11,   3,   0 ],
                  [   4,  76,   0,   0,   0,   0,  14,   8,  15,   7,   7,   0,   0 ],
                  [   1,  99,   0,   0,   5,   1,  19,  28,   6,  13,  12,   0,   0 ],
                  [   4,  71,   0,   6,  47,   0,  31,   0,  15,   0,   4,   0,   0 ] ] },

    { name: "KrstlChoir", algorithm: 7, feedback: 7, transpose: 5,      // D03
      operators: [[   5,  99,   0,   0,   3,   6,  14,   8,  15,   4,   5,   3,   0 ],
                  [   4,  99,   0,   0,   4,   8,  11,   8,  15,   7,   7,   0,   0 ],
                  [   1,  89,   0,   0,   5,   1,  15,   7,  15,   8,   7,   0,   0 ],
                  [   4,  67,   0,   0,  24,   8,  31,   0,  15,   6,   4,   0,   0 ] ] },

    { name: "Metalimba", algorithm: 3, feedback: 0, transpose: -12,     // D04
      operators: [[   2,  99,   0,   0,   4,   0,  31,  14,   0,   0,   6,   1,   1 ],
                  [   1,  77,   0,   0,  21,   1,  31,  16,   8,   0,   4,   2,   1 ],
                  [   1,  77,   0,   0,  22,   0,  31,  11,   8,   0,   5,   2,   1 ],
                  [   7,  85,   0,   0,  40,   0,  31,  23,   5,   0,   5,   2,   1 ] ] },

    { name: "WaterGlass", algorithm: 2, feedback: 7, transpose: 0,      // D05
      operators: [[   1,  99,   0,   0,   4,   0,  31,  31,  15,  15,   8,   1,   0 ],
                  [   1,  99,   0,   0,   7,   0,  31,  20,   5,  16,   5,   2,   0 ],
                  [   1,  99,   0,   0,  12,   0,  31,  11,  15,  18,   8,   1,   0 ],
                  [   1,  65,   0,   0,  50,   0,  31,  31,  15,   0,   5,   0,   0 ] ] },

    { name: "BowedBell", algorithm: 5, feedback: 3, transpose: -12,     // D06
      operators: [[   1,  98,   0,   0,   4,   0,  11,  31,  15,   2,   5,   2,   0 ],
                  [   1,  71,   0,   0,  10,   0,  10,   7,  15,   4,   4,   2,   0 ],
                  [   1,  99,   0,   0,  13,   0,  11,  31,  15,   2,   4,   2,   0 ],
                  [   2,  85,   0,   0,  34,   0,  11,   4,  15,   5,   4,   2,   0 ] ] },

    { name: ">>WOW<<", algorithm: 2, feedback: 7, transpose: -12,       // D07
      operators: [[   1,  99,   0,   0,   4,   0,  31,  31,  15,   0,  12,   2,   0 ],
                  [   1,  76,   0,   0,   0,   0,  31,  16,  15,   0,   4,   0,   0 ],
                  [   2,  85,   0,   0,   0,   0,  15,   4,  10,   2,  10,   1,   0 ],
                  [   1,  69,   0,   0,   4,   0,  31,  12,  10,  13,   8,   1,   0 ] ] },

    { name: "Fuzzy Koto", algorithm: 3, feedback: 7, transpose: -12,    // D08
      operators: [[   1,  97,   0,   0,   8,   0,  22,  13,   2,   6,   6,   3,   1 ],
                  [   1,  67,   0,   0,  25,   0,  25,  14,   0,   1,   4,   1,   0 ],
                  [   6,  84,   1,   3,  61,   0,  31,  18,   7,  16,   6,   0,   0 ],
                  [   1,  79,   0,   0,   8,   0,  22,   2,   6,   0,   4,   1,   0 ] ] },

    { name: "Spc Midiot", algorithm: 4, feedback: 7, transpose: 0,      // D09
      operators: [[   1,  99,   0,   0,   0,   0,   5,  21,  15,   0,   8,   4,   0 ],
                  [   1,  82,   0,   0,   8,   0,  20,  20,  11,   0,   5,   1,   0 ],
                  [   2,  96,   0,   0,  20,   0,  21,   3,   6,   0,   6,   1,   0 ],
                  [   8,  75,   1,   0,  61,   0,   4,   7,  13,   0,   9,   0,   1 ] ] },

    { name: "Gurgle", algorithm: 5, feedback: 7, transpose: -12,        // D10
      operators: [[   2,  99,   1,   0,  12,   0,   2,   3,  15,   0,   6,   0,   0 ],
                  [   1,  85,   0,   0,   0,   0,  25,  11,  15,   1,   1,   0,   0 ],
                  [   8,  99,   1,   0,   8,   0,   1,  16,  15,   0,   6,   0,   0 ],
                  [   1,  68,   1,   3,   6,   0,  31,  17,  15,   0,   1,   0,   0 ] ] },

    { name: "Hole in 1", algorithm: 5, feedback: 7, transpose: 0,       // D11
      operators: [[   1,  98,   0,   0,  16,   0,  31,  18,   0,  16,  11,   0,   1 ],
                  [   1,  51,   0,   0,  39,   0,  21,   7,  14,   0,  15,   0,   1 ],
                  [   1,  88,   0,   0,  13,   0,  20,  12,  10,  17,   5,   0,   1 ],
                  [   1,  84,   0,   0,  17,   0,  31,  20,  11,   0,   1,   0,   0 ] ] },

    { name: "Birds", algorithm: 5, feedback: 0, transpose: -12,         // D12
      operators: [[   1,  99,   0,   0,  63,   0,  31,  31,  15,   0,  15,   0,   0 ],
                  [   1,  75,   0,   0,   1,   0,  31,  31,  15,   0,  15,   0,   0 ],
                  [   1,  99,   0,   0,  63,   0,  19,  31,  15,   0,  14,   0,   0 ],
                  [   1,  81,   0,   0,   1,   0,  31,  31,  15,   0,   7,   0,   0 ] ] },

    { name: "MalibuNite", algorithm: 1, feedback: 7, transpose: -24,    // D13
      operators: [[   1,  91,   0,   0,   0,   0,  11,  22,  15,   0,   7,   0,   0 ],
                  [   1,  99,   0,   0,  41,   0,  31,  31,  15,   0,   1,   0,   0 ],
                  [   1,  99,   0,   0,  53,   0,  31,  31,  15,   0,   3,   0,   0 ],
                  [   1,  99,   0,   0,  63,   0,  31,  31,  15,   0,   1,   0,   0 ] ] },

    { name: "Helicopter", algorithm: 5, feedback: 7, transpose: 0,      // D14
      operators: [[   1,  99,   1,   0,  22,   0,  14,  31,  15,   0,   4,   0,   0 ],
                  [   3,  98,   0,   0,   0,   0,  31,  31,  15,   0,   1,   0,   0 ],
                  [   1,  99,   1,   0,  41,   0,  14,  31,  15,   0,   4,   0,   0 ],
                  [   1,  92,   0,   0,   0,   0,  13,  31,  15,   0,   1,   0,   0 ] ] },

    { name: "Flight Sim", algorithm: 3, feedback: 7, transpose: -24,    // D15
      operators: [[   1,  92,   0,   0,  13,   0,  14,  31,  15,   0,   6,   0,   0 ],
                  [   1,  89,   0,   0,   4,   0,  31,  31,  15,   0,   1,   0,   0 ],
                  [   1,  67,   0,   0,  16,   0,  31,  31,  15,   0,   5,   0,   0 ],
                  [   1,  73,   0,   0,   4,   0,  31,  31,  15,   0,   4,   0,   0 ] ] },

    { name: "Brthbells", algorithm: 5, feedback: 0, transpose: 0,       // D16
      operators: [[   1,  99,   0,   0,  16,   0,  13,   9,  12,   0,   2,   2,   1 ],
                  [   5,  88,   0,   0,  39,   0,  28,   7,  14,   0,   1,   1,   1 ],
                  [   5,  99,   0,   0,   4,   0,  14,   4,  10,   0,   2,   2,   1 ],
                  [   1,  85,   0,   0,  18,   4,  28,   8,  14,   0,   3,   1,   0 ] ] },

    { name: "Storm Wind", algorithm: 4, feedback: 6, transpose: -24,    // D17
      operators: [[   5,  99,   0,   0,   0,   0,  15,   6,  12,   0,   1,   2,   0 ],
                  [   2,  96,   0,   0,  17,   0,  20,  11,   9,   4,   1,   1,   0 ],
                  [   1,  99,   0,   0,   0,   0,  20,   7,   5,   1,   3,   1,   0 ],
                  [   6,  67,   0,   0,  10,   0,  18,   8,   5,   1,   3,   1,   0 ] ] },

    { name: "Alarm Call", algorithm: 3, feedback: 4, transpose: 0,      // D18
      operators: [[   1,  92,   1,   2,  63,  15,  31,  31,  15,   0,   6,   0,   0 ],
                  [   6,  71,   1,   6,  17,   0,  31,  31,  15,   0,   4,   0,   0 ],
                  [   1,  58,   0,   0,  11,   0,  31,  31,  15,   0,   6,   0,   0 ],
                  [   5,  46,   0,   0,  63,   0,  31,  31,  15,   0,   3,   0,   0 ] ] },

    { name: "Racing Car", algorithm: 3, feedback: 7, transpose: 0,      // D19
      operators: [[   1,  99,   0,   0,   4,   0,  21,  31,  15,   0,   3,   0,   0 ],
                  [   1,  53,   0,   0,   4,   0,  31,  31,  15,   0,   1,   0,   0 ],
                  [   1,  91,   0,   0,   1,   0,  31,  31,  15,   0,   3,   0,   0 ],
                  [   1,  71,   0,   0,   0,   0,  31,  31,  15,   0,   2,   0,   0 ] ] },

    { name: "Whistling", algorithm: 5, feedback: 7, transpose: 0,       // D20
      operators: [[   1,  94,   0,   0,   8,   0,  13,   8,  14,   0,   9,   2,   0 ],
                  [   1,  56,   0,   0,   1,   0,  25,  16,   8,   0,   9,   0,   0 ],
                  [   1,  78,   0,   0,   8,   0,  15,   9,  15,   0,   8,   2,   0 ],
                  [   1,  78,   0,   0,   7,   0,  31,  15,   0,   0,   8,   4,   0 ] ] },

    { name: "Space Talk", algorithm: 6, feedback: 0, transpose: 0,      // D21
      operators: [[   1,  99,   0,   0,   4,   0,   8,  31,  15,   2,   9,   2,   0 ],
                  [   5,  99,   0,   0,   6,   0,   6,  31,  15,   3,   1,   2,   0 ],
                  [   7,  99,   0,   0,   9,   0,  11,  31,  15,   4,   1,   2,   0 ],
                  [   8,  99,   0,   0,  11,   0,   5,  31,  15,   1,   1,   4,   0 ] ] },

    { name: "Space Vibe", algorithm: 8, feedback: 0, transpose: 6,      // D22
      operators: [[   6,  99,   0,   0,   4,   0,  31,   0,  15,   6,   2,   1,   0 ],
                  [   1,  99,   0,   0,   4,   0,  25,   0,  15,  15,   7,   1,   0 ],
                  [   6,  99,   0,   0,  13,   0,  25,   0,  15,  15,   7,   2,   0 ],
                  [   2,  98,   0,   0,  13,   0,  25,  15,  15,  15,   7,   0,   0 ] ] },

    { name: "Timpani", algorithm: 3, feedback: 7, transpose: -12,       // D23
      operators: [[   1,  99,   0,   0,   0,   0,  31,  17,  15,  12,   4,   2,   0 ],
                  [   1,  60,   0,   0,   0,   0,  31,  15,  15,   7,   4,   0,   0 ],
                  [   1,  82,   0,   0,   2,   0,  31,  15,  12,  17,   3,   1,   0 ],
                  [   1,  65,   1,   0,  60,   0,  29,  18,   0,   0,   3,   0,   0 ] ] },

    { name: "FM Hi-Hats", algorithm: 4, feedback: 7, transpose: 0,      // D24
      operators: [[   1,  99,   0,   0,   8,   0,  31,  13,   4,  31,  15,   2,   0 ],
                  [   4,  75,   0,   0,  22,   0,  31,   9,  15,   0,   4,   0,   0 ],
                  [   1,  86,   0,   0,  22,   0,  31,  12,  15,   0,   6,   0,   0 ],
                  [   8,  99,   0,   0,  59,   0,  31,  12,  15,   0,   5,   0,   0 ] ] },

    { name: "Bass Drum", algorithm: 4, feedback: 7, transpose: -11,     // D25
      operators: [[   1,  99,   0,   0,   0,   0,  30,  20,   0,  19,  15,   0,   0 ],
                  [   1,  82,   0,   0,   0,   0,  31,  18,   0,  19,   2,   1,   0 ],
                  [   1,  86,   1,   0,  28,   0,  31,  20,   0,  19,   3,   2,   0 ],
                  [   1,  95,   1,   0,  45,   0,  31,  31,   0,  19,   3,   0,   0 ] ] },

    { name: "Tube Bells", algorithm: 5, feedback: 4, transpose: 12,     // D26
      operators: [[   1,  94,   0,   0,   4,   0,  24,  24,  14,   3,   1,   0,   2 ],
                  [   1,  76,   0,   0,   5,   0,  21,  14,  13,   0,   1,   0,   2 ],
                  [   1,  99,   0,   0,   4,   0,  28,   6,   7,   4,   2,   0,   2 ],
                  [   1,  71,   0,   0,   5,   0,  26,   4,  11,   1,   1,   0,   0 ] ] },

    { name: "Noise Shot", algorithm: 4, feedback: 7, transpose: 11,     // D27
      operators: [[   1,  99,   0,   0,   6,   0,  30,  11,   9,  19,  15,   0,   0 ],
                  [   1,  82,   0,   0,   5,   0,  31,  18,   0,  19,   2,   1,   0 ],
                  [   1,  86,   1,   0,  40,   0,  31,  20,   0,  19,   3,   1,   0 ],
                  [   1,  95,   1,   0,  61,   0,  31,  31,   0,  19,   3,   0,   0 ] ] },

    { name: "Snare 1", algorithm: 4, feedback: 7, transpose: -12,       // D28
      operators: [[   1,  99,   1,   0,   5,   0,  31,  31,  15,  15,   8,   0,   1 ],
                  [   1,  95,   0,   0,   0,   2,  31,  20,   8,   8,   5,   0,   1 ],
                  [   1,  99,   0,   0,  11,   0,  31,  31,  15,  16,   8,   0,   3 ],
                  [   1,  98,   1,   0,  50,   0,  31,  31,  15,   0,   5,   0,   0 ] ] },

    { name: "Snare 2", algorithm: 5, feedback: 7, transpose: -12,       // D29
      operators: [[   1,  99,   1,   0,   5,   0,  31,  31,  15,  15,   8,   0,   1 ],
                  [   1,  99,   0,   0,   2,   0,  31,  20,   8,   8,   5,   1,   1 ],
                  [   8,  99,   0,   0,  11,   0,  31,   4,  15,  16,   8,   0,   1 ],
                  [   7,  99,   0,   7,  50,   0,  31,   0,  15,   0,   5,   0,   0 ] ] },

    { name: "Hand Drum", algorithm: 2, feedback: 7, transpose: 0,       // D30
      operators: [[   1,  99,   0,   0,   4,   1,  31,   5,   0,   7,   3,   1,   3 ],
                  [   1,  99,   0,   0,   0,   3,  31,  24,   3,   3,   3,   0,   2 ],
                  [   1,  60,   0,   0,   8,   1,  29,   7,   6,   6,   3,   1,   0 ],
                  [   1,  80,   0,   0,   0,   1,  31,  22,   7,   0,   3,   1,   0 ] ] },

    { name: "Synballs", algorithm: 2, feedback: 5, transpose: -6,       // D31
      operators: [[   1,  99,   0,   0,  24,   0,  31,  31,   8,   5,   2,   1,   2 ],
                  [   1,  95,   0,   0,   5,   0,  25,  22,  11,   0,   1,   1,   1 ],
                  [   1,  88,   0,   0,  57,   0,  21,  28,  11,   6,   1,   1,   2 ],
                  [   1,  98,   0,   0,  54,   0,  31,  31,  14,   0,   1,   1,   0 ] ] },

    { name: "Efem Toms", algorithm: 5, feedback: 7, transpose: 8,       // D32
      operators: [[   1,  99,   0,   0,   6,   0,  30,   9,   9,  13,   6,   0,   0 ],
                  [   1,  82,   0,   0,   5,   0,  31,  16,   5,  11,   2,   1,   0 ],
                  [   1,  86,   1,   0,  40,   0,  31,  15,   6,  14,   3,   1,   0 ],
                  [   1,  95,   1,   0,  61,   0,  31,  18,   5,  19,   3,   0,   0 ] ] },
];
// END FACTORY VOICES
