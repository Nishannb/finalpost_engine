/**
 * LAYERED EXPLAINER CAPTIONS (2026-12-08 P4, experimental): the SHARED kinetic typography engine on the Subject Stage.
 *
 * There is ONE kinetic typography engine: the Stage 1 Composer (stages/kinetic/composer/composeKinetic.ts). The standalone Kinetic style reaches it through
 * pipeline/kineticEngineStage.ts runKineticEngineStage -> composeKinetic -> blueprint.kinetic -> remotion
 * kinetic/KineticTrack. This adapter is the layered explainer's path to the SAME functions: composeKinetic (beats, semantic emphasis, hierarchy, voice / identity, motion, timing,
 * verification, coverage) with the result drawn by the SAME KineticTrack (remotion SubjectStage/StageKineticCaptions.tsx).
 * Nothing here plans, emphasises, sizes or animates a word. It only passes the composition context in:
 *
 *   1. the caption CONTEXTS on the timeline: cutaway (full-frame B-roll: Basic captions, no kinetic type) > split (the speaker window of a split-screen speaker frame) >
 *      behind (behind-speaker assets on screen: the band BELOW them) > full (talking head: the whole frame);
 *   2. one Composer solve per caption REGION: the region's size as the canvas, the speaker box mapped into it (through the same speaker-frame transform the renderer applies),
 *      only the words spoken in that region's windows;
 *   3. each spec held to its windows; the renderer draws a region only inside them and never over a cutaway (Basic captions there).
 *
 * Deterministic when `director` is null (the offline / test path). In production the edit's Director call is passed for the main (full-frame) region only, so the paid call count
 * is the standalone style's (one), never one per region.
 */
import {composeKinetic, type ComposerReport} from '../kinetic/composer/composeKinetic.ts';
import type {DirectorCall} from '../kinetic/director.ts';
import type {KineticIdentity} from '../kinetic/presetIdentity.ts';
import type {RenderSpec} from '../kinetic/schema.ts';
import {FULLSCREEN_OBJECT_POSITION} from '../../pipeline/kineticEngineStage.ts';
import {speakerFrameAt, speakerFramePoint, type SpeakerFrameLike} from './stageMotion.ts';

/** 'stage' = the stage's own text composition is on screen (its words are drawn by it): no kinetic region, captions muted there by the stage's drawn windows */
export type CaptionContextMode = 'cutaway' | 'stage' | 'split' | 'behind' | 'full';
export type PxRect = {x: number; y: number; w: number; h: number};
export type CaptionContext = {start: number; end: number; mode: CaptionContextMode; region: PxRect | null};
type ElementLike = {id: string; start: number; end: number; rect: {x: number; y: number; w: number; h: number}};
export type LayeredStageInput = {
  spans: ReadonlyArray<{start: number; end: number; design?: {kind?: string; elements?: readonly ElementLike[]}}>;
  cutaways?: ReadonlyArray<{start: number; end: number}>;
  speakerFrames?: readonly SpeakerFrameLike[];
  /** windows the stage's OWN compositions draw the words in (production: its text cards); no kinetic type there */
  ownedWindows?: ReadonlyArray<{start: number; end: number}>;
};

/** gap between the lowest asset edge and the caption band (px) */
export const BEHIND_GAP_PX = 36;
/** the caption band below behind-speaker assets is never shorter than this share of the frame */
export const BEHIND_MIN_FRAC = 0.4;
/** an element still shows for its exit animation after `end` */
const EXIT_TAIL_SEC = 0.35;
/** a context shorter than this joins its neighbour */
export const MIN_CONTEXT_SEC = 0.6;
/** P5: minimum distance (px) from a caption region's edge to any visible word (entries and exits included) */
export const LAYERED_CAPTION_MARGIN_PX = 12;
const isSplit = (f: SpeakerFrameLike) => f.box.w < 0.999 || f.box.h < 0.999 || f.box.x > 0.001 || f.box.y > 0.001;
const r10 = (v: number) => Math.round(v / 10) * 10;

/** The caption context at every instant, as merged intervals over [0, durationSec). Pure. */
export function layeredCaptionContexts(stage: LayeredStageInput, durationSec: number, canvas: {w: number; h: number}): CaptionContext[] {
  const W = canvas.w, H = canvas.h;
  const cut = (stage.cutaways ?? []).filter(c => c.end > c.start);
  const splits = (stage.speakerFrames ?? []).filter(f => f.end > f.start && isSplit(f));
  const elements = stage.spans.flatMap(s => (s.design?.kind === 'layered' ? s.design.elements ?? [] : []));
  const cuts = new Set<number>([0, durationSec]);
  const owned = (stage.ownedWindows ?? []).filter(o => o.end > o.start);
  for (const c of cut) cuts.add(c.start).add(c.end);
  for (const o of owned) cuts.add(o.start).add(o.end);
  for (const f of splits) cuts.add(f.start).add(f.end);
  for (const e of elements) cuts.add(e.start).add(e.end + EXIT_TAIL_SEC);
  const ts = [...cuts].filter(t => t >= 0 && t <= durationSec).sort((a, b) => a - b);
  const out: CaptionContext[] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const a = ts[i]!, b = ts[i + 1]!;
    if (b - a < 1e-6) continue;
    const m = (a + b) / 2;
    let ctx: CaptionContext;
    const f = splits.find(x => m >= x.start && m < x.end);
    if (cut.some(c => m >= c.start && m < c.end)) ctx = {start: a, end: b, mode: 'cutaway', region: null};
    else if (owned.some(o => m >= o.start && m < o.end)) ctx = {start: a, end: b, mode: 'stage', region: null};
    else if (f) ctx = {start: a, end: b, mode: 'split', region: {x: r10(f.box.x * W), y: r10(f.box.y * H), w: r10(f.box.w * W), h: H - r10(f.box.y * H)}};
    else {
      const on = elements.filter(e => m >= e.start && m < e.end + EXIT_TAIL_SEC);
      if (on.length) {
        const bottom = Math.max(...on.map(e => (e.rect.y + e.rect.h) * H)) + BEHIND_GAP_PX;
        const y = r10(Math.min(bottom, H * (1 - BEHIND_MIN_FRAC)));
        ctx = {start: a, end: b, mode: 'behind', region: {x: 0, y, w: W, h: H - y}};
      } else ctx = {start: a, end: b, mode: 'full', region: {x: 0, y: 0, w: W, h: H}};
    }
    out.push(ctx);
  }
  // a sliver (< MIN_CONTEXT_SEC, e.g. an exit tail or a frame edge) takes its longer non-cutaway neighbour's region: no caption region exists for a blink
  for (let i = 0; i < out.length; i++) {
    const c = out[i]!;
    if (c.mode === 'cutaway' || c.mode === 'stage' || c.end - c.start >= MIN_CONTEXT_SEC) continue;
    const prev = out[i - 1], next = out[i + 1];
    const pick = [prev, next].filter((n): n is CaptionContext => Boolean(n && n.mode !== 'cutaway' && n.mode !== 'stage')).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    if (pick) { c.mode = pick.mode; c.region = pick.region; }
  }
  const merged: CaptionContext[] = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && last.mode === c.mode && JSON.stringify(last.region) === JSON.stringify(c.region) && Math.abs(last.end - c.start) < 1e-6) last.end = c.end;
    else merged.push({...c});
  }
  return merged;
}

/** The speaker box (composition fractions of the full frame) as drawn inside a region at time t (speaker frame applied), in region fractions, clipped. Pure. */
export function speakerBoxInRegion(box: {x: number; y: number; w: number; h: number}, region: PxRect, frames: readonly SpeakerFrameLike[] | undefined, t: number, canvas: {w: number; h: number}): {x: number; y: number; w: number; h: number} | null {
  const s = speakerFrameAt(frames, t);
  const a = speakerFramePoint(s, box.x * canvas.w, box.y * canvas.h, canvas.w, canvas.h);
  const b = speakerFramePoint(s, (box.x + box.w) * canvas.w, (box.y + box.h) * canvas.h, canvas.w, canvas.h);
  const x0 = Math.max(region.x, Math.min(a.x, b.x)), x1 = Math.min(region.x + region.w, Math.max(a.x, b.x));
  const y0 = Math.max(region.y, Math.min(a.y, b.y)), y1 = Math.min(region.y + region.h, Math.max(a.y, b.y));
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  const k = (v: number) => Math.round(v * 1e4) / 1e4;
  return {x: k((x0 - region.x) / region.w), y: k((y0 - region.y) / region.h), w: k((x1 - x0) / region.w), h: k((y1 - y0) / region.h)};
}

/**
 * Each event / caption / scene element is held to the window it overlaps most (its end clamped to that window's end): a spec solved for one region never holds past its windows, and
 * an event the Composer pre-rolled a few frames before its window keeps its words. Only an element that overlaps no window is dropped. Pure.
 */
export function clipSpecToWindows(spec: RenderSpec, windows: ReadonlyArray<{start: number; end: number}>): {spec: RenderSpec; dropped: number; clamped: number} {
  const fps = spec.fps;
  let dropped = 0, clamped = 0;
  const fit = <T extends {inFrame: number; outFrame: number}>(x: T): T | null => {
    const ov = (win: {start: number; end: number}) => Math.min(x.outFrame + 1, Math.ceil(win.end * fps - 1e-6)) - Math.max(x.inFrame, Math.ceil(win.start * fps - 1e-6));
    const w = [...windows].sort((a, b) => ov(b) - ov(a))[0];
    if (!w || ov(w) <= 0) { dropped += 1; return null; }
    // the END is clamped; the start never moves (word frames are relative to inFrame). A few pre-roll frames before the window are simply not drawn: the renderer draws a region
    // only inside its windows (stageMotion.stageKineticRegionAt), and never during a cutaway
    const last = Math.ceil(w.end * fps - 1e-6) - 1;
    if (x.outFrame <= last) return x;
    clamped += 1;
    return {...x, outFrame: Math.max(x.inFrame, last)};
  };
  const events = spec.events.map(fit).filter((x): x is RenderSpec['events'][number] => x !== null);
  const captions = spec.captions.map(fit).filter((x): x is RenderSpec['captions'][number] => x !== null);
  const scene = spec.scene?.map(fit).filter((x): x is NonNullable<RenderSpec['scene']>[number] => x !== null);
  return {spec: {...spec, events, captions, ...(spec.scene ? {scene} : {})}, dropped, clamped};
}

export type LayeredKineticRegion = {id: string; mode: 'full' | 'behind' | 'split'; region: PxRect; windows: Array<{start: number; end: number}>; spec: RenderSpec};
export type LayeredKineticResult = {
  regions: LayeredKineticRegion[];
  contexts: CaptionContext[];
  report: {
    regions: Array<{id: string; mode: string; region: PxRect; words: number; ok: boolean; failure?: string; coverage?: ComposerReport['coverage']; events: number; clippedDropped: number; clippedClamped: number; startsInCutaway: number; director: boolean}>;
    basicWords: number;
    /** words inside the stage's own text compositions (drawn by them) */
    stageWords: number;
    kineticWords: number;
    /** words whose region the Composer could not solve (even window by window): shown with Basic captions instead (the renderer's fallback); reported, must be 0 to call the style done */
    basicFallbackWords: number;
  };
};

/** The layered explainer's captions from the shared kinetic engine. */
/** 2026-12-08: the longest chunk a rejected single-window solve is retried in (seconds) */
export const LAYERED_RETRY_CHUNK_SEC = 20;

/** Splits one window into consecutive chunks of at most ~maxSec, each cut at the widest word gap near the limit; every word lands in exactly one chunk. Pure. */
export function chunkWindow<W extends {start: number; end: number}>(win: {start: number; end: number}, words: W[], maxSec: number): Array<{w: {start: number; end: number}; words: W[]}> {
  const out: Array<{w: {start: number; end: number}; words: W[]}> = [];
  let i = 0, from = win.start;
  while (i < words.length) {
    let j = i;
    while (j + 1 < words.length && words[j + 1]!.end - words[i]!.start <= maxSec) j++;
    // prefer the widest gap in the last third of the chunk
    if (j + 1 < words.length && j > i) {
      let best = j, gap = -1;
      for (let k = Math.max(i, j - Math.ceil((j - i) / 3)); k <= j; k++) { const g = words[k + 1]!.start - words[k]!.end; if (g > gap) { gap = g; best = k; } }
      j = best;
    }
    const last = j + 1 >= words.length;
    const to = last ? win.end : (words[j]!.end + words[j + 1]!.start) / 2;
    out.push({w: {start: from, end: to}, words: words.slice(i, j + 1)});
    from = to; i = j + 1;
  }
  return out;
}

export async function planLayeredKineticCaptions(input: {
  captionWords: ReadonlyArray<{text: string; start: number; end: number}>;
  fps: number; width: number; height: number; durationSec: number;
  /** the measured speaker box, composition fractions of the full frame (the standalone style's input) */
  speakerBox: {x: number; y: number; w: number; h: number};
  stage: LayeredStageInput;
  /** P5: keep every visible word inside its region (the shared engine's `layout.contain`); default on. `false` = the P4 behaviour (comparison / reproduction only) */
  contain?: boolean;
  identity?: KineticIdentity;
  plate?: {luminance?: number; color?: string; grid?: ArrayLike<number>};
  /** existing edit zooms (output seconds), full-frame region only */
  zoomTriggers?: ReadonlyArray<{start: number; end: number; scale: number; focus?: {x: number; y: number}}>;
  /** the edit's Director (ONE call), main region only; null = deterministic */
  director?: DirectorCall | null;
}): Promise<LayeredKineticResult> {
  const W = input.width, H = input.height, canvas = {w: W, h: H};
  const contexts = layeredCaptionContexts(input.stage, input.durationSec, canvas);
  const ctxAt = (t: number) => contexts.find(c => t >= c.start && t < c.end) ?? contexts[contexts.length - 1]!;
  const key = (r: PxRect) => `${r.x},${r.y},${r.w},${r.h}`;
  const groups = new Map<string, {mode: 'full' | 'behind' | 'split'; region: PxRect; windows: Array<{start: number; end: number}>; words: Array<{text: string; start: number; end: number}>}>();
  for (const c of contexts) {
    if (!c.region || c.mode === 'cutaway' || c.mode === 'stage') continue;
    const g = groups.get(key(c.region)) ?? {mode: c.mode, region: c.region, windows: [], words: []};
    g.windows.push({start: c.start, end: c.end});
    groups.set(key(c.region), g);
  }
  let basicWords = 0, stageWords = 0;
  for (const w of input.captionWords) {
    const c = ctxAt((w.start + w.end) / 2);
    if (c.mode === 'stage') { stageWords += 1; continue; }
    if (c.mode === 'cutaway' || !c.region) { basicWords += 1; continue; }
    groups.get(key(c.region))!.words.push({text: w.text, start: w.start, end: w.end});
  }
  // the main region (most words) carries the Director call and the plate grid; the others are deterministic
  const ordered = [...groups.values()].filter(g => g.words.length).sort((a, b) => b.words.length - a.words.length);
  const cutaways = (input.stage.cutaways ?? []).map(c => ({start: c.start, end: c.end}));
  const regions: LayeredKineticRegion[] = [];
  const report: LayeredKineticResult['report'] = {regions: [], basicWords, stageWords, kineticWords: 0, basicFallbackWords: 0};
  // one solve per region; a solve the Composer's own verifier rejects is retried window by window; what still fails is left to the Basic caption track (the renderer shows Basic
  // wherever no region covers the time: explicit and reported, never North Star, never a blank)
  type Job = {id: string; mode: 'full' | 'behind' | 'split'; region: PxRect; windows: Array<{start: number; end: number}>; words: Array<{text: string; start: number; end: number}>; director: DirectorCall | null; retry: boolean};
  const jobs: Job[] = ordered.map((g, i) => ({id: `${g.mode}-${g.region.y}-${g.region.h}`, mode: g.mode, region: g.region, windows: g.windows, words: g.words, director: i === 0 ? input.director ?? null : null, retry: false}));
  while (jobs.length) {
    const g = jobs.shift()!;
    const id = g.id;
    const mid = g.windows.reduce((best, w) => (w.end - w.start > best.end - best.start ? w : best), g.windows[0]!);
    const t = g.mode === 'split' ? (mid.start + mid.end) / 2 : mid.start + 1e-3;
    const box = g.mode === 'split' ? speakerBoxInRegion(input.speakerBox, g.region, input.stage.speakerFrames, t, canvas) : speakerBoxInRegion(input.speakerBox, g.region, undefined, 0, canvas);
    const full = g.mode === 'full';
    // the full-frame region keeps the speaker frames' push-ins as zooms (the type clears the zoomed face); a region solve has no zoom of its own
    const pushIns = full ? (input.stage.speakerFrames ?? []).filter(f => !isSplit(f) && f.scale > 1.001).map(f => ({start: f.start, end: f.end, scale: f.scale, focus: {x: f.fx, y: f.fy}})) : [];
    const director = g.director;
    const composed = await composeKinetic({
      captionWords: g.words, fps: input.fps, width: g.region.w, height: g.region.h, durationSec: input.durationSec,
      ...(box ? {speaker: {box, source: 'vision' as const, srcW: g.region.w, srcH: g.region.h, objectPosition: FULLSCREEN_OBJECT_POSITION}} : {}),
      zoomTriggers: full ? [...(input.zoomTriggers ?? []), ...pushIns] : [], zoomEnabled: full, punchIns: false, matchCut: false,
      ...(input.plate ? {plate: full ? input.plate : {...(input.plate.luminance !== undefined ? {luminance: input.plate.luminance} : {}), ...(input.plate.color ? {color: input.plate.color} : {})}} : {}),
      ...(input.identity ? {identity: input.identity} : {}),
      // P5: the region is the permitted area (the renderer clips to it): the SHARED engine keeps every visible word, entry and exit included, inside it with a margin
      ...(input.contain !== false ? {layout: {contain: {marginPx: LAYERED_CAPTION_MARGIN_PX}}} : {}),
      director,
    });
    if (!composed.spec || !composed.report.ok) {
      const failure = composed.report.failure ?? 'no_spec';
      let parts = g.windows.map((w, k) => ({w, k, words: g.words.filter(x => (x.start + x.end) / 2 >= w.start && (x.start + x.end) / 2 < w.end)})).filter(p => p.words.length);
      // 2026-12-08: ONE long window (e.g. the whole talk full-frame when nothing was placed) that the verifier rejects is retried in time-bounded chunks cut at word gaps
      if (!g.retry && parts.length === 1) parts = chunkWindow(parts[0]!.w, parts[0]!.words, LAYERED_RETRY_CHUNK_SEC).map((c, k) => ({w: c.w, k, words: c.words}));
      if (!g.retry && parts.length > 1) {
        report.regions.push({id, mode: g.mode, region: g.region, words: g.words.length, ok: false, failure: `${failure}:retry_per_window`, events: 0, clippedDropped: 0, clippedClamped: 0, startsInCutaway: 0, director: Boolean(director)});
        jobs.unshift(...parts.map(p => ({id: `${id}-w${p.k}`, mode: g.mode, region: g.region, windows: [p.w], words: p.words, director: null, retry: true})));
        continue;
      }
      report.regions.push({id, mode: g.mode, region: g.region, words: g.words.length, ok: false, failure: `${failure}:basic_fallback`, events: 0, clippedDropped: 0, clippedClamped: 0, startsInCutaway: 0, director: Boolean(director)});
      report.basicFallbackWords += g.words.length;
      continue;
    }
    const clipped = clipSpecToWindows(composed.spec, g.windows);
    // B-roll ownership: no event may START inside a cutaway (a few pre-roll frames that overlap one are never drawn: the region is gated off there)
    const inCut = clipped.spec.events.filter(e => cutaways.some(c => e.inFrame / input.fps >= c.start && e.inFrame / input.fps < c.end - 0.25)).length;
    regions.push({id, mode: g.mode, region: g.region, windows: g.windows.map(w => ({start: +w.start.toFixed(3), end: +w.end.toFixed(3)})), spec: clipped.spec});
    report.kineticWords += g.words.length;
    report.regions.push({id, mode: g.mode, region: g.region, words: g.words.length, ok: true, coverage: composed.report.coverage, events: clipped.spec.events.length, clippedDropped: clipped.dropped, clippedClamped: clipped.clamped, startsInCutaway: inCut, director: Boolean(director)});
  }
  return {regions, contexts, report};
}
