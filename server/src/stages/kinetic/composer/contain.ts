/**
 * COMPOSITION-AWARE MOTION CONTAINMENT (2026-12-08 P5). Part of the shared kinetic typography engine (composeKinetic), OPTIONAL: absent = nothing runs, every spec is byte-identical.
 *
 * The solver already proves every word's RESTING pose inside the safe rect. Entries and exits travel (slides, pushes, tilts), and on a full-frame canvas a word leaving past the frame
 * edge is simply cut by the edge. When the edit is drawn inside a smaller permitted area (a split-screen window, the band behind the speaker, a margin-protected full frame), that travel
 * would cut letters at the area's edge. With `contain`, every VISIBLE word (event opacity x word opacity >= VISIBLE_OPACITY) of every frame stays inside the area minus `marginPx`:
 *
 *   1. an event that already fits is left untouched;
 *   2. otherwise its travel is scaled toward its resting pose (one factor lambda per event, the largest that fits: x / y / z / scale / tilt of the block keyframes and of every word's
 *      keyframes). Font sizes, timing, opacity, emphasis, layout and hierarchy are unchanged; only the travel distance is shortened, never removed unless it must be;
 *   3. fallback when even the resting pose does not fit the area: the whole event is translated inward (deliberate, reported) — never clipped, never scaled down;
 *   4. if that still cannot fit, the event is reported `unfit` (the caller decides; the renderer would clip).
 *
 * The permitted area may change over time (`areas`: a speaker window that moves), each frame is checked against the area of that frame.
 */
import {interpolateKeyframes, wordAabbAt, restingRange, type Rect} from '../geometry.ts';
import {interpolateWordKeys} from '../motion.ts';
import type {RenderSpec} from '../schema.ts';

type Ev = RenderSpec['events'][number];
type Line = Ev['lines'][number];
export type ContainArea = {fromFrame: number; toFrame: number; rect: Rect};
export type ContainOptions = {
  /** permitted area in spec px (default: the whole canvas) */
  area?: Rect;
  /** time-varying permitted areas (frames, [from, to)); a frame outside every entry uses `area` */
  areas?: readonly ContainArea[];
  /** minimum distance (px) from the area edge to any visible word box (default 12) */
  marginPx?: number;
};
export type ContainReport = {checked: number; adjusted: Array<{id: string; lambda: number}>; /** cards whose RESTING pose is inside the area but nearer its edge than marginPx: their travel keeps that resting distance instead */ tightened: Array<{id: string; marginPx: number}>; shifted: Array<{id: string; dx: number; dy: number}>; unfit: Array<{id: string; overPx: number}>};

/** below this opacity a word is not visible ink */
export const VISIBLE_OPACITY = 0.02;
export const CONTAIN_MARGIN_PX = 12;

/** the word's ink box at `frame` in spec px, including the block's 2D rotation (rotateDeg, about the block centre, as KineticTrack applies it); null when it is not visible */
export function visibleWordBox(ev: Ev, line: Line, frame: number): Rect | null {
  if (frame < ev.inFrame || frame >= ev.outFrame) return null;
  const k = interpolateKeyframes(ev.keyframes, frame);
  const wk = line.wordKeyframes.length ? interpolateWordKeys(line.wordKeyframes, frame) : null;
  if (k.opacity * (wk?.opacity ?? 1) < VISIBLE_OPACITY) return null;
  const b = wordAabbAt(ev, line, frame);
  const deg = ev.rotateDeg ?? 0;
  if (!deg) return b;
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const pts = [[b.left, b.top], [b.right, b.top], [b.right, b.bottom], [b.left, b.bottom]].map(([x, y]) => ({x: k.x + (x! - k.x) * c - (y! - k.y) * s, y: k.y + (x! - k.x) * s + (y! - k.y) * c}));
  return {left: Math.min(...pts.map(p => p.x)), top: Math.min(...pts.map(p => p.y)), right: Math.max(...pts.map(p => p.x)), bottom: Math.max(...pts.map(p => p.y))};
}

const areaAt = (spec: Pick<RenderSpec, 'width' | 'height'>, o: ContainOptions, frame: number): Rect =>
  o.areas?.find(a => frame >= a.fromFrame && frame < a.toFrame)?.rect ?? o.area ?? {left: 0, top: 0, right: spec.width, bottom: spec.height};

/** worst overflow (px, > 0 = outside the area minus margin) of any visible word of `ev`, over every frame */
function eventOverflow(spec: Pick<RenderSpec, 'width' | 'height'>, ev: Ev, o: ContainOptions): number {
  const m = o.marginPx ?? CONTAIN_MARGIN_PX;
  let worst = -Infinity;
  for (let f = ev.inFrame; f < ev.outFrame; f += 1) {
    const r = areaAt(spec, o, f);
    for (const l of ev.lines) {
      const b = visibleWordBox(ev, l, f);
      if (!b) continue;
      worst = Math.max(worst, r.left + m - b.left, r.top + m - b.top, b.right - (r.right - m), b.bottom - (r.bottom - m));
    }
  }
  return worst;
}

/** measurement for tests / reports: visible word-frames, those outside the area (minus margin), the worst overflow (px) */
export function measureContainment(spec: Pick<RenderSpec, 'width' | 'height' | 'events'>, o: ContainOptions = {}, gate?: (frame: number) => boolean): {visible: number; outside: number; worstPx: number; examples: string[]} {
  const m = o.marginPx ?? 0;
  let visible = 0, outside = 0, worstPx = 0;
  const examples: string[] = [];
  for (const ev of spec.events) for (const l of ev.lines) for (let f = ev.inFrame; f < ev.outFrame; f += 1) {
    if (gate && !gate(f)) continue;
    const b = visibleWordBox(ev, l, f);
    if (!b) continue;
    visible += 1;
    const r = areaAt(spec, o, f);
    const over = Math.max(r.left + m - b.left, r.top + m - b.top, b.right - (r.right - m), b.bottom - (r.bottom - m));
    if (over > 0.5) { outside += 1; worstPx = Math.max(worstPx, over); if (examples.length < 6) examples.push(`${ev.id} "${l.text}" f${f} +${over.toFixed(0)}px`); }
  }
  return {visible, outside, worstPx: Math.round(worstPx), examples};
}

/** the event's travel scaled toward its resting pose by `lambda` (1 = unchanged, 0 = a fade in place) */
function scaleTravel(ev: Ev, lambda: number): Ev {
  const ranges = ev.lines.map(l => restingRange(ev, l));
  const from = Math.min(...ranges.map(r => r[0])), to = Math.max(...ranges.map(r => r[1]));
  const restFrame = Math.round(Math.min(ev.outFrame - 1, Math.max(ev.inFrame, to >= from ? (from + to) / 2 : (ev.inFrame + ev.outFrame) / 2)));
  const R = interpolateKeyframes(ev.keyframes, restFrame);
  const lerp = (r: number, v: number) => r + lambda * (v - r);
  return {
    ...ev,
    keyframes: ev.keyframes.map(k => ({...k, x: lerp(R.x, k.x), y: lerp(R.y, k.y), z: lerp(R.z, k.z), scale: lerp(R.scale, k.scale), rotateX: lerp(R.rotateX, k.rotateX), rotateY: lerp(R.rotateY, k.rotateY)})),
    lines: ev.lines.map(l => {
      if (!l.wordKeyframes.length) return l;
      // each word's own resting pose (a word entering later is still at its entry offset at the event's rest frame)
      const [a, b] = restingRange(ev, l);
      const lineRest = Math.round(Math.min(ev.outFrame - 1, Math.max(ev.inFrame, b >= a ? (a + b) / 2 : (ev.inFrame + l.enterFrame + ev.outFrame) / 2)));
      const W = interpolateWordKeys(l.wordKeyframes, lineRest);
      return {...l, wordKeyframes: l.wordKeyframes.map(k => ({...k, x: lerp(W.x, k.x), y: lerp(W.y, k.y), z: lerp(W.z, k.z), scale: lerp(W.scale, k.scale), rotateY: lerp(W.rotateY, k.rotateY)}))};
    }),
  };
}

function translate(ev: Ev, dx: number, dy: number): Ev {
  return {...ev, keyframes: ev.keyframes.map(k => ({...k, x: k.x + dx, y: k.y + dy}))};
}

/** the inward translation that best fits the event's visible boxes into the area (per axis; 0 when the axis cannot fit either way) */
function inwardShift(spec: Pick<RenderSpec, 'width' | 'height'>, ev: Ev, o: ContainOptions): {dx: number; dy: number} {
  const m = o.marginPx ?? CONTAIN_MARGIN_PX;
  let needR = 0, needL = 0, needD = 0, needU = 0;
  for (let f = ev.inFrame; f < ev.outFrame; f += 1) {
    const r = areaAt(spec, o, f);
    for (const l of ev.lines) {
      const b = visibleWordBox(ev, l, f);
      if (!b) continue;
      needR = Math.max(needR, r.left + m - b.left); needL = Math.max(needL, b.right - (r.right - m));
      needD = Math.max(needD, r.top + m - b.top); needU = Math.max(needU, b.bottom - (r.bottom - m));
    }
  }
  const dx = needR > 0 && needL > 0 ? 0 : needR > 0 ? needR : needL > 0 ? -needL : 0;
  const dy = needD > 0 && needU > 0 ? 0 : needD > 0 ? needD : needU > 0 ? -needU : 0;
  return {dx: Math.ceil(dx), dy: Math.ceil(dy)};
}

/** the parts of one card (`b2-vs`, `b2-vs.r1`, `b2-vs.b`) move as one: one travel factor / shift per card */
const cardOf = (id: string) => id.split('.')[0]!;

export function containMotion(spec: RenderSpec, o: ContainOptions = {}): {spec: RenderSpec; report: ContainReport} {
  const report: ContainReport = {checked: 0, adjusted: [], tightened: [], shifted: [], unfit: []};
  const groups = new Map<string, number[]>();
  spec.events.forEach((ev, i) => groups.set(cardOf(ev.id), [...(groups.get(cardOf(ev.id)) ?? []), i]));
  const events = [...spec.events];
  for (const [card, idx] of groups) {
    report.checked += 1;
    const orig = idx.map(i => spec.events[i]!);
    // the margin for this card: the requested one, or (when the verified resting pose already sits nearer the edge, still inside the area) that resting distance: travel never takes
    // a word closer to the edge than its own resting pose, and never outside the area
    const restOver = Math.max(...orig.map(ev => eventOverflow(spec, scaleTravel(ev, 0), {...o, marginPx: 0})));
    const m0 = o.marginPx ?? CONTAIN_MARGIN_PX;
    const m = restOver <= 0 ? Math.min(m0, Math.floor(-restOver)) : m0;
    if (m < m0) report.tightened.push({id: card, marginPx: m});
    const oc = {...o, marginPx: m};
    const over = (evs: readonly Ev[]) => Math.max(...evs.map(ev => eventOverflow(spec, ev, oc)));
    if (over(orig) <= 0) continue;
    let next: Ev[] | null = null;
    if (over(orig.map(ev => scaleTravel(ev, 0))) <= 0) {
      let lo = 0, hi = 1;
      for (let k = 0; k < 10; k += 1) {
        const mid = (lo + hi) / 2;
        if (over(orig.map(ev => scaleTravel(ev, mid))) <= 0) lo = mid; else hi = mid;
      }
      next = orig.map(ev => scaleTravel(ev, lo));
      report.adjusted.push({id: card, lambda: Math.round(lo * 1000) / 1000});
    } else {
      // the resting pose itself does not fit this area: a deliberate inward move of the still pose (never a clip, never a smaller font)
      const still = orig.map(ev => scaleTravel(ev, 0));
      const shifts = still.map(ev => inwardShift(spec, ev, oc));
      const dx = shifts.reduce((a, s) => (Math.abs(s.dx) > Math.abs(a) ? s.dx : a), 0), dy = shifts.reduce((a, s) => (Math.abs(s.dy) > Math.abs(a) ? s.dy : a), 0);
      const moved = still.map(ev => translate(ev, dx, dy));
      const left = over(moved);
      if (left <= 0) { next = moved; report.shifted.push({id: card, dx, dy}); } else report.unfit.push({id: card, overPx: Math.round(left)});
    }
    if (next) idx.forEach((i, k) => { events[i] = next![k]!; });
  }
  return {spec: report.adjusted.length || report.shifted.length ? {...spec, events} : spec, report};
}
