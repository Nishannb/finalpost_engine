/**
 * Recording-cleanup acceptance (AI Clean Cut, Kinetic Typography, Layered Explainer: the cuts / polish speech path). FinalPost cleans a recording, it does not summarize it:
 * only fillers, dead air and failed attempts go. Each case runs the same merge analyzeVideo runs on that path (autoTrim strictCleanup + cleanupRetakeExclusions -> keepSegmentsFor)
 * and checks the KEPT WORDS and their timestamps, not only that a function returned.
 */
import {describe, expect, it} from 'vitest';
import type {KeepSegment, TimeRange, WordToken} from '../../types/blueprint.ts';
import {autoTrimSilence, keepSegmentsFor, NATURAL_PAUSE_SEC} from './autoTrim.ts';
import {cleanupRetakeExclusions} from './cleanupRetakes.ts';
import {mergeTimeRanges} from './scriptRetakeTrim.ts';

const WORD = 0.3;
const GAP = 0.05;

/** Words from a script; `<1.5>` inserts a 1.5 s pause, `word@2.0` holds a word for 2 s. */
function say(script: string, start = 0.5): {words: WordToken[]; end: number} {
  const words: WordToken[] = [];
  let t = start;
  for (const piece of script.split(/\s+/).filter(Boolean)) {
    const pause = /^<([\d.]+)>$/.exec(piece);
    if (pause) {
      t += Number(pause[1]);
      continue;
    }
    const held = /^(.*)@([\d.]+)$/.exec(piece);
    const len = held ? Number(held[2]) : WORD;
    words.push({text: held ? held[1]! : piece, start: Number(t.toFixed(3)), end: Number((t + len).toFixed(3))});
    t += len + GAP;
  }
  return {words, end: t};
}

type Run = {kept: WordToken[]; removed: WordToken[]; keepSegments: KeepSegment[]; exclusions: TimeRange[]; duration: number};

function clean(script: string, opts: {regions?: TimeRange[]; tail?: number} = {}): Run {
  const {words, end} = say(script);
  const duration = Number((end + (opts.tail ?? 0.5)).toFixed(3));
  const silence = autoTrimSilence(words, {thresholdSec: 0.4, paddingSec: 0.08, sourceDurationSec: duration, removeFillers: true, strictCleanup: true, ...(opts.regions ? {speechRegions: opts.regions} : {})});
  const retakes = cleanupRetakeExclusions(words, {sourceDurationSec: duration, paddingSec: 0.08, maxRemovalFrac: 0.5});
  const exclusions = mergeTimeRanges([...silence.trimExclusions, ...retakes.trimExclusions]);
  const keepSegments = keepSegmentsFor(exclusions, duration);
  const inside = (word: WordToken) => keepSegments.some(seg => word.start >= seg.sourceStart - 1e-6 && word.end <= seg.sourceEnd + 1e-6);
  const cut = (word: WordToken) => exclusions.some(range => (word.start + word.end) / 2 >= range.start && (word.start + word.end) / 2 <= range.end);
  for (const word of words) expect(inside(word) || cut(word), `"${word.text}" is half cut`).toBe(true); // a word is either kept WHOLE or removed, never clipped
  return {kept: words.filter(word => !cut(word)), removed: words.filter(cut), keepSegments, exclusions, duration};
}

const textOf = (words: WordToken[]) => words.map(word => word.text).join(' ');
const allWords = (script: string) => textOf(say(script).words);
/** Output time of a source time (through the keep segments). */
const outputTime = (segments: KeepSegment[], source: number) => {
  const seg = segments.find(item => source >= item.sourceStart - 1e-6 && source <= item.sourceEnd + 1e-6)!;
  return seg.outputStart + (source - seg.sourceStart);
};

describe('must be removed', () => {
  it('"Uhm, I think this is a good idea" loses only "Uhm", and its neighbours are kept whole', () => {
    // (the silence pass refuses to leave under 3 s, so the line sits in a realistic clip)
    const run = clean('Uhm, I think this is a good idea. It came from a customer call last week and we built it in two days.');
    expect(textOf(run.removed)).toBe('Uhm,');
    expect(textOf(run.kept)).toBe('I think this is a good idea. It came from a customer call last week and we built it in two days.');
    const i = run.kept[0]!;
    expect(run.exclusions.some(range => range.start < i.end && range.end > i.start)).toBe(false); // no cut touches "I"
    const uhm = run.removed[0]!;
    expect(run.exclusions.some(range => range.start <= uhm.start + 0.02 && range.end >= uhm.end - 0.02)).toBe(true); // the filler itself is cut
  });

  it('long genuine silence between two sentences is shortened to a natural pause; both sentences stay', () => {
    // (the silence pass never removes more than 40% of a clip, so the two sentences sit in a realistic clip)
    const script = 'This is the first point, and it matters because most people skip it entirely. <3> This is the second point, and it builds directly on the first one you just heard.';
    const run = clean(script);
    expect(textOf(run.kept)).toBe(allWords(script));
    const a = run.kept.find(word => word.text === 'entirely.')!;
    const b = run.kept.find(word => word.text === 'This' && word.start > a.end)!;
    const sourceGap = b.start - a.end;
    const outputGap = outputTime(run.keepSegments, b.start) - outputTime(run.keepSegments, a.end);
    expect(sourceGap).toBeGreaterThan(3);
    expect(outputGap).toBeCloseTo(NATURAL_PAUSE_SEC, 2);
  });

  it('"I think this is a good— I think this is a good product" keeps the complete delivery', () => {
    const run = clean('I think this is a good— <0.6> I think this is a good product.');
    expect(textOf(run.kept)).toBe('I think this is a good product.');
    expect(textOf(run.removed)).toBe('I think this is a good—');
    expect(run.kept[0]!.start).toBeGreaterThan(run.removed.at(-1)!.end); // the LATER take is the one kept
  });

  it('several failed attempts then one complete sentence: only the complete delivery stays, with what follows', () => {
    const run = clean('I think this is a. <0.8> I think this is a good. <1> I think this is a good product. It saves me two hours a day.');
    expect(textOf(run.kept)).toBe('I think this is a good product. It saves me two hours a day.');
  });

  it('a restart that stops on a dangling word ("the—") keeps the restart', () => {
    const run = clean('So I think this is the <0.4> I think this is a great product for teams.');
    expect(textOf(run.kept)).toBe('So I think this is a great product for teams.');
  });

  it('a cut-off repeat after a complete delivery is removed (the complete delivery wins)', () => {
    const run = clean('I think this is a great product. <0.5> I think this is a— <1> Anyway, it saves time.');
    expect(textOf(run.kept)).toBe('I think this is a great product. Anyway, it saves time.');
  });

  it('a stumbled function word ("the the") loses one copy', () => {
    const run = clean('We sold the the first thousand copies in a week.');
    expect(textOf(run.kept)).toBe('We sold the first thousand copies in a week.');
  });

  it('hesitation sounds between attempts do not hide the restart', () => {
    const run = clean('I think this is a good— um <0.5> I think this is a good product.');
    expect(textOf(run.kept)).toBe('I think this is a good product.');
  });
});

describe('must be preserved', () => {
  const keepsEverything = (script: string, opts?: Parameters<typeof clean>[1]) => {
    const run = clean(script, opts);
    expect(textOf(run.kept)).toBe(allWords(script));
    expect(run.removed).toEqual([]);
    return run;
  };

  it('a three-step list whose steps share nouns', () => {
    keepsEverything(
      'First, they are using organic content with value. Second, they are offering their audience a free group option. And third, they are offering exclusive help with a paid group option. The reason it works is that a free group option shows low resistance from your audience.',
    );
    keepsEverything('Step one, post free content every day. Step two, post free content and add a call to action. Step three, sell the paid course.');
  });

  it('an explanation followed by a more detailed explanation', () => {
    keepsEverything('Figma made design tools collaborative. Before that, every designer worked alone on a file. Figma made design tools collaborative for whole teams in the browser, so ten people could edit one file at once.');
  });

  it('a sentence repeated 30 seconds later as a recap', () => {
    const middle = Array.from({length: 12}, (_, i) => `Here is supporting detail number ${i} for the idea.`).join(' <0.3> ');
    const run = keepsEverything(`Consistency beats intensity every single time. ${middle} So remember, consistency beats intensity every single time.`);
    const first = run.kept.find(word => word.text === 'Consistency')!;
    const recap = run.kept.find(word => word.text === 'consistency')!;
    expect(recap.start - first.start).toBeGreaterThan(30);
  });

  it('"It is not about the money, it is not about the fame" (deliberate rhetorical repetition)', () => {
    keepsEverything('It is not about the money, it is not about the fame, it is about the work.');
    keepsEverything('It is not about the money. <0.6> It is not about the fame. <0.6> It is about the work.');
    keepsEverything('We need to act. <0.5> We need to act now.');
    keepsEverything('Never give up. Never give up.');
  });

  it('a long held word and a deliberate pause are kept as they are', () => {
    const run = keepsEverything('And that is when we raised@2.0 two million. <0.6> In one week.');
    const held = run.kept.find(word => word.text === 'raised')!;
    expect(held.end - held.start).toBeCloseTo(2.0, 3);
    const a = run.kept.find(word => word.text === 'million.')!;
    const b = run.kept.find(word => word.text === 'In')!;
    // the 0.65 s deliberate pause (0.6 + the normal word gap) is not shortened at all
    expect(outputTime(run.keepSegments, b.start) - outputTime(run.keepSegments, a.end)).toBeCloseTo(b.start - a.end, 3);
  });

  it('examples, supporting details and context', () => {
    keepsEverything(
      'Most creators quit in the first ninety days. For example, my friend Sam posted for two months, got forty views a video, and stopped. The context matters: the algorithm tests new accounts slowly. That is why the first ninety days feel empty.',
    );
  });

  it('meaningful speech with no confident retake: similar sentences with a swapped word both stay', () => {
    keepsEverything('Figma revolutionized the design space. <0.5> Figma redefined the design space for teams.');
    keepsEverything('This product changed my business. This product changed my life.');
  });

  it('"yeah", "yes", "well", "ok", "ah" are speech, not fillers', () => {
    keepsEverything('Yeah, this works. <0.5> Yes. Well, it depends. Ok, ah, I see what you mean.');
  });

  it('speech the ASR missed but the voice detector heard is not cut as silence', () => {
    // a 2.4 s ASR gap between "launch." and "Then" with VAD speech in its middle: only the silent edges beyond the natural pause may go
    const {words} = say('We planned the launch. <2.4> Then we shipped it.');
    const a = words.find(word => word.text === 'launch.')!;
    const b = words.find(word => word.text === 'Then')!;
    const missed = {start: a.end + 0.8, end: b.start - 0.8};
    const regions = [{start: words[0]!.start, end: a.end}, missed, {start: b.start, end: words.at(-1)!.end}];
    const run = keepsEverything('We planned the launch. <2.4> Then we shipped it.', {regions});
    expect(run.keepSegments.some(seg => seg.sourceStart <= missed.start + 1e-6 && seg.sourceEnd >= missed.end - 1e-6)).toBe(true);
  });
});

describe('retake evidence: a repeat alone is never enough (2026-12-10 tightening)', () => {
  const keepsEverything = (script: string) => {
    const run = clean(script);
    expect(textOf(run.kept)).toBe(allWords(script));
    return run;
  };

  it('REMOVE: "I think this is a good— I think this is a good product."', () => {
    const run = clean('I think this is a good— I think this is a good product. It saves me two hours a day.');
    expect(textOf(run.kept)).toBe('I think this is a good product. It saves me two hours a day.');
    expect(textOf(run.removed)).toBe('I think this is a good—');
  });

  it('REMOVE: "We need to build a... We need to build a better product."', () => {
    const run = clean('We need to build a... <0.7> We need to build a better product. Our users told us so.');
    expect(textOf(run.kept)).toBe('We need to build a better product. Our users told us so.');
    expect(textOf(run.removed)).toBe('We need to build a...');
  });

  it('REMOVE: an incomplete sentence followed by the complete corrected version', () => {
    const run = clean('The best way to grow is to <0.8> The best way to grow is to post every single day. Nothing else comes close.');
    expect(textOf(run.kept)).toBe('The best way to grow is to post every single day. Nothing else comes close.');
    // the same, when the ASR put no punctuation on the abandoned attempt and the restart carries on
    const bare = clean('I think this is a good I think this is a good product for small teams.');
    expect(textOf(bare.kept)).toBe('I think this is a good product for small teams.');
  });

  it('REMOVE: a chain of failed attempts keeps only the final complete delivery', () => {
    const run = clean('I think this is a— <0.6> I think this is a good. <1> I think this is a good product. It saves me two hours a day.');
    expect(textOf(run.kept)).toBe('I think this is a good product. It saves me two hours a day.');
  });

  it('PRESERVE: "This is really important. This is really important."', () => {
    keepsEverything('This is really important. This is really important. Write it down before you forget.');
    keepsEverything('This is really important. <0.8> This is really important.');
  });

  it('PRESERVE: "Never give up. Never give up."', () => {
    keepsEverything('Never give up. Never give up. That is what my coach told me.');
  });

  it('PRESERVE: a complete sentence followed by a deliberate repetition that builds on it', () => {
    keepsEverything('You have to show up every day. You have to show up every day, even when nobody is watching.');
    keepsEverything('Figma raised millions of dollars. Figma raised millions of dollars by solving one single problem.');
  });

  it('PRESERVE: a recap or explanation that repeats earlier information', () => {
    keepsEverything('Post once a day for ninety days. It sounds simple, but most people stop after two weeks. So again, post once a day for ninety days.');
  });
});
