/**
 * Layered explainer captions (2026-12-08 P4): the SHARED kinetic typography engine (Stage 1 Composer) per caption region, Basic captions over full-frame B-roll.
 * Offline: the Composer runs with director = null (its deterministic direction); fixtures are the saved Stage 1 inputs of the P1 clip and its P2 composition.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {composeKinetic} from '../kinetic/composer/composeKinetic.ts';
import {visibleWordBox} from '../kinetic/composer/contain.ts';
import type {RenderSpec} from '../kinetic/schema.ts';
/** every VISIBLE line box active in [t0, t1) as canvas fractions (the containment measure; release-safe replacement of the hybrid editor's measure) */
function kineticTextDuring(spec: RenderSpec, t0: number, t1: number): Array<{rect: {x: number; y: number; w: number; h: number}}> {
  const out: Array<{rect: {x: number; y: number; w: number; h: number}}> = [];
  for (let f = Math.floor(t0 * spec.fps); f < Math.ceil(t1 * spec.fps); f++) for (const e of spec.events) for (const l of e.lines) {
    const b = visibleWordBox(e, l, f);
    if (b) out.push({rect: {x: b.left / spec.width, y: b.top / spec.height, w: (b.right - b.left) / spec.width, h: (b.bottom - b.top) / spec.height}});
  }
  return out;
}
import {FULLSCREEN_OBJECT_POSITION} from '../../pipeline/kineticEngineStage.ts';
import {resolveKineticIdentity} from '../../lib/kineticIdentity.ts';
import {keyRects} from './layeredComposition.ts';
import {clipSpecToWindows, layeredCaptionContexts, MIN_CONTEXT_SEC, planLayeredKineticCaptions, speakerBoxInRegion, LAYERED_CAPTION_MARGIN_PX} from './layeredKineticCaptions.ts';
import {stageCaptionModeAt, stageCutawayAt, stageKineticRegionAt} from './stageMotion.ts';

const ENGINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => JSON.parse(readFileSync(path.join(ENGINE, p), 'utf8'));
const inputs = read('server/src/stages/subjectStage/fixtures/layeredP1Inputs.json');
const p2 = read('server/src/stages/subjectStage/fixtures/layeredP2Blueprint.json');
const W = 1080, H = 1920, fps = 30, canvas = {w: W, h: H};
const identity = resolveKineticIdentity(inputs.captionPreset, []);
const words = p2.captionWords as Array<{text: string; start: number; end: number}>;
const dur = p2.outputDurationSec as number;

const el = (id: string, start: number, end: number, y: number, h: number) => ({id, start, end, rect: {x: 0.06, y, w: 0.88, h}});
const SPLIT = {start: 16, end: 23, box: {x: 0, y: 0.44, w: 1, h: 0.56}, scale: 1, fx: 0.5, fy: 0.54, transitionSec: 0.7};

describe('caption contexts (cutaway > split > behind > full)', () => {
  const stage = {spans: [{start: 9, end: 12, design: {kind: 'layered', elements: [el('a', 9, 12, 0.05, 0.3)]}}, {start: 16, end: 23, design: {kind: 'layered', elements: [el('b', 17, 22, 0.02, 0.4)]}}],
    cutaways: [{start: 5, end: 7}, {start: 7, end: 8.5}], speakerFrames: [SPLIT, {start: 1, end: 4, box: {x: 0, y: 0, w: 1, h: 1}, scale: 1.1, fx: 0.5, fy: 0.4}]};
  const ctx = layeredCaptionContexts(stage, 30, canvas);
  const at = (t: number) => ctx.find(c => t >= c.start && t < c.end)!;
  it('talking head (and a push-in) = the full frame', () => { expect(at(2).mode).toBe('full'); expect(at(2).region).toEqual({x: 0, y: 0, w: W, h: H}); });
  it('two consecutive B-roll segments = one cutaway context, no kinetic region, no gap between them', () => {
    expect(at(5).mode).toBe('cutaway'); expect(at(7.01).mode).toBe('cutaway'); expect(at(5).region).toBeNull();
    expect(ctx.filter(c => c.mode === 'cutaway')).toEqual([{start: 5, end: 8.5, mode: 'cutaway', region: null}]);
  });
  it('behind-speaker assets: the band below the lowest asset (+ gap)', () => {
    const c = at(10);
    expect(c.mode).toBe('behind');
    expect(c.region!.y).toBeGreaterThanOrEqual((0.05 + 0.3) * H + 30);
    expect(c.region!.y + c.region!.h).toBe(H);
  });
  it('split screen wins over its own band assets: the speaker window', () => { expect(at(19).mode).toBe('split'); expect(at(19).region).toEqual({x: 0, y: 840, w: W, h: H - 840}); });
  it('contexts tile the video in order; no context shorter than MIN_CONTEXT_SEC except cutaways', () => {
    expect(ctx[0]!.start).toBe(0); expect(ctx[ctx.length - 1]!.end).toBe(30);
    for (let i = 1; i < ctx.length; i++) expect(ctx[i]!.start).toBeCloseTo(ctx[i - 1]!.end, 6);
    for (const c of ctx) if (c.mode !== 'cutaway') expect(c.end - c.start).toBeGreaterThanOrEqual(MIN_CONTEXT_SEC);
  });
});

describe('the speaker box follows the split transform into the window', () => {
  it('maps and clips the box into region fractions', () => {
    const region = {x: 0, y: 840, w: W, h: H - 840};
    const b = speakerBoxInRegion(inputs.speakerBox, region, [SPLIT], 19.5, canvas)!;
    expect(b.y).toBeGreaterThanOrEqual(0); expect(b.y + b.h).toBeLessThanOrEqual(1.0001); expect(b.w).toBeCloseTo(1, 3);
    expect(speakerBoxInRegion(inputs.speakerBox, {x: 0, y: 0, w: W, h: H}, undefined, 0, canvas)).toEqual(inputs.speakerBox);
  });
});

describe('clipSpecToWindows keeps word timing (start never moves) and never holds past a window', () => {
  const spec = {fps: 30, width: W, height: H, events: [{id: 'a', inFrame: 88, outFrame: 140, fps: 30, lines: []}, {id: 'b', inFrame: 400, outFrame: 420, fps: 30, lines: []}], captions: []} as never;
  it('pre-roll kept, end clamped, an event outside every window dropped', () => {
    const r = clipSpecToWindows(spec, [{start: 3, end: 4}]);
    expect((r.spec.events as Array<{inFrame: number; outFrame: number}>)).toEqual([expect.objectContaining({inFrame: 88, outFrame: 119})]);
    expect(r.dropped).toBe(1); expect(r.clamped).toBe(1);
  });
});

describe('ONE engine: the adapter calls the standalone Composer (same function, same result)', () => {
  it('a stage with no assets / frames / cutaways = exactly the Composer solve the standalone style makes for the same inputs', async () => {
    const r = await planLayeredKineticCaptions({captionWords: words, fps, width: W, height: H, durationSec: dur, speakerBox: inputs.speakerBox, stage: {spans: []}, identity, director: null});
    const direct = await composeKinetic({captionWords: words, fps, width: W, height: H, durationSec: dur, speaker: {box: inputs.speakerBox, source: 'vision', srcW: W, srcH: H, objectPosition: FULLSCREEN_OBJECT_POSITION},
      zoomTriggers: [], zoomEnabled: true, punchIns: false, matchCut: false, identity, director: null, layout: {contain: {marginPx: LAYERED_CAPTION_MARGIN_PX}}});
    expect(r.regions).toHaveLength(1);
    expect(r.regions[0]!.spec).toEqual(clipSpecToWindows(direct.spec!, [{start: 0, end: dur}]).spec);
  });
  it('P5: the containment is the shared engine\'s own option: without it the same call gives the standalone spec, and they differ ONLY in travel (same events, words, sizes, timing)', async () => {
    const base = {captionWords: words, fps, width: W, height: H, durationSec: dur, speaker: {box: inputs.speakerBox, source: 'vision' as const, srcW: W, srcH: H, objectPosition: FULLSCREEN_OBJECT_POSITION},
      zoomTriggers: [], zoomEnabled: true, punchIns: false, matchCut: false, identity, director: null};
    const plain = (await composeKinetic(base)).spec!, held = (await composeKinetic({...base, layout: {contain: {marginPx: LAYERED_CAPTION_MARGIN_PX}}})).spec!;
    const shape = (sp: typeof plain) => sp.events.map(e => [e.id, e.inFrame, e.outFrame, e.composition, e.lines.map(l => [l.text, l.fontPx, l.role, l.enterFrame]), e.keyframes.map(k => [k.frame, k.opacity])]);
    expect(shape(held)).toEqual(shape(plain));
    expect(held.scene).toEqual(plain.scene);
  });
  it('source: the adapter imports composeKinetic from the Stage 1 Composer module; the renderer draws with the standalone KineticTrack', () => {
    const adapter = readFileSync(path.join(ENGINE, 'server/src/stages/subjectStage/layeredKineticCaptions.ts'), 'utf8');
    expect(adapter).toMatch(/import \{composeKinetic, type ComposerReport\} from '\.\.\/kinetic\/composer\/composeKinetic\.ts';/);
    expect(readFileSync(path.join(ENGINE, 'server/src/pipeline/kineticEngineStage.ts'), 'utf8')).toMatch(/import \{composeKinetic, type ComposerReport\} from '\.\.\/stages\/kinetic\/composer\/composeKinetic\.ts';/);
    expect(readFileSync(path.join(ENGINE, 'remotion/src/components/SubjectStage/StageKineticCaptions.tsx'), 'utf8')).toMatch(/import \{KineticTrack\} from '\.\.\/\.\.\/kinetic\/KineticTrack';/);
    expect(readFileSync(path.join(ENGINE, 'remotion/src/ShortVideo.tsx'), 'utf8')).toMatch(/import \{KineticTrack\} from '\.\/kinetic\/KineticTrack';/);
    // no second caption engine: the adapter plans / emphasises / animates nothing itself
    expect(adapter).not.toMatch(/analyzeBeats|planSemantic|assignLevels|readableVoice|KineticEventView/);
  });
});

describe('the P2 composition: behind-speaker, split screen, two B-roll', async () => {
  const r = await planLayeredKineticCaptions({captionWords: words, fps, width: W, height: H, durationSec: dur, speakerBox: inputs.speakerBox, stage: p2.subjectStage, identity, director: null});
  const stage = {...p2.subjectStage, kineticCaptions: r.regions};
  it('kinetic captions in behind-speaker AND split-screen regions, and the talking head', () => {
    expect(new Set(r.regions.map(x => x.mode))).toEqual(new Set(['full', 'behind', 'split']));
    for (const x of r.regions) expect(x.spec.events.length).toBeGreaterThan(0);
  });
  it('every spoken word is captioned: kinetic outside the B-roll, Basic inside it, no fallback', () => {
    expect(r.report.kineticWords + r.report.basicWords).toBe(words.length);
    expect(r.report.basicFallbackWords).toBe(0);
    expect(r.report.basicWords).toBeGreaterThan(0);
  });
  it('frame by frame: Basic over every B-roll frame (fades included), kinetic everywhere else, never both', () => {
    for (let f = 0; f < Math.round(dur * fps); f++) {
      const t = f / fps;
      const mode = stageCaptionModeAt(stage, t);
      const region = stageKineticRegionAt(stage, t);
      if (stageCutawayAt(stage, t)) { expect(mode).toBe('basic'); expect(region).toBeUndefined(); } else { expect(mode).toBe('kinetic'); expect(region).toBeDefined(); }
    }
  });
  it('into and out of each B-roll: the frame before is kinetic, the first and last are Basic, the frame after is kinetic again', () => {
    for (const c of p2.subjectStage.cutaways as Array<{start: number; end: number}>) {
      const first = Math.ceil(c.start * fps - 1e-9), after = Math.ceil(c.end * fps - 1e-9);
      expect(stageCaptionModeAt(stage, (first - 1) / fps)).toBe('kinetic');
      expect(stageCaptionModeAt(stage, first / fps)).toBe('basic');
      expect(stageCaptionModeAt(stage, (after - 1) / fps)).toBe('basic');
      expect(stageCaptionModeAt(stage, after / fps)).toBe('kinetic');
    }
  });
  it('the region changes with the composition (correct configuration across transitions)', () => {
    const mode = (t: number) => stageKineticRegionAt(stage, t)?.mode;
    expect(mode(3)).toBe('full'); expect(mode(10)).toBe('behind'); expect(mode(19)).toBe('split'); expect(mode(25)).toBe('behind');
  });
  it('no kinetic text on a visible asset\'s key content (measured every 0.1 s with the hybrid editor\'s word boxes)', () => {
    const elements = (p2.subjectStage.spans as Array<{design: {elements: never[]}}>).flatMap(s => s.design.elements);
    const hits: string[] = [];
    for (const x of r.regions) for (let t = 0; t < dur; t += 0.1) {
      if (!x.windows.some(w => t >= w.start && t < w.end)) continue;
      for (const k of kineticTextDuring(x.spec, t, t + 0.1)) {
        const bx = x.region.x + k.rect.x * x.region.w, by = x.region.y + k.rect.y * x.region.h, bw = k.rect.w * x.region.w, bh = k.rect.h * x.region.h;
        for (const e of elements as Array<{id: string; start: number; end: number}>) {
          if (t + 0.1 <= e.start || t >= e.end) continue;
          for (const kr of keyRects(e as never, canvas)) if (by < kr.y + kr.h && kr.y < by + bh && bx < kr.x + kr.w && kr.x < bx + bw) hits.push(`${t.toFixed(1)} ${e.id}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
  it('one Director call at most (main region only)', () => { expect(r.report.regions.filter(x => x.director)).toHaveLength(0); });
});

describe('fallback: a time no region covers shows Basic, never the edit\'s styled track', () => {
  it('stageCaptionModeAt', () => {
    const stage = {matteUrl: 'm', spans: [], kineticCaptions: [{region: {x: 0, y: 0, w: W, h: H}, windows: [{start: 0, end: 5}]}]};
    expect(stageCaptionModeAt(stage, 2)).toBe('kinetic');
    expect(stageCaptionModeAt(stage, 6)).toBe('basic');
    expect(stageCaptionModeAt({matteUrl: 'm', spans: []}, 6)).toBe('edit');
  });
});

describe('ShortVideo: no North Star / karaoke / boxed captions while the kinetic regions own the words (source wiring)', () => {
  const src = readFileSync(path.join(ENGINE, 'remotion/src/ShortVideo.tsx'), 'utf8');
  it('the ordinary caption track (the only North Star / design-token user) is hidden in kinetic mode', () => {
    expect(src).toMatch(/const stageKineticNow = stageCaptionMode === 'kinetic';/);
    expect(src).toMatch(/const openingShowing = [^;]*\|\| stageKineticNow;/);
  });
  it('the regions mount after the cutaways (front) and the standalone kinetic mount is untouched', () => {
    expect(src).toMatch(/<StageKineticCaptions stage=\{\(activeStage \?\? degradedStage\)!\} \/>/);
    expect(src).toMatch(/<KineticTrack spec=\{blueprint\.kinetic\} layer="front" foreground=\{Boolean\(blueprint\.subjectForeground \|\| subjectStageForeground\)\} \/>/);
    expect(src).toMatch(/const stageOwnsPictures = !blueprint\.kinetic && /);
  });
});

describe('chunkWindow (2026-12-08: a rejected single long window is retried in bounded chunks)', () => {
  it('every word in exactly one chunk, chunks contiguous over the window, each <= the limit, cut at a gap', async () => {
    const {chunkWindow} = await import('./layeredKineticCaptions.ts');
    const ws = Array.from({length: 120}, (_, i) => ({text: `w${i}`, start: i * 0.75 + (i % 9 === 0 ? 0.3 : 0), end: i * 0.75 + 0.6}));
    const chunks = chunkWindow({start: 0, end: 92}, ws, 20);
    expect(chunks.flatMap(c => c.words)).toEqual(ws);
    expect(chunks[0]!.w.start).toBe(0);
    expect(chunks.at(-1)!.w.end).toBe(92);
    for (let k = 1; k < chunks.length; k++) expect(chunks[k]!.w.start).toBe(chunks[k - 1]!.w.end);
    for (const c of chunks) expect(c.words.at(-1)!.end - c.words[0]!.start).toBeLessThanOrEqual(20);
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    expect(chunkWindow({start: 0, end: 5}, ws.slice(0, 3), 20)).toHaveLength(1);
    expect(chunkWindow({start: 0, end: 5}, [], 20)).toEqual([]);
  });
});
