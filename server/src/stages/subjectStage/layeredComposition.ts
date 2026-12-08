/**
 * P1 LAYERED EXPLAINER (2026-12-07, experimental; produced only by the offline P1 script, never by analyze): the `layered` Subject Stage span design. Several EXISTING motion
 * templates are staged BEHIND the person at measured rects; the renderer (remotion/src/components/SubjectStage/LayeredComposition.tsx) draws each template at its native
 * design size, crops it to its content and scales it into the rect. This module is PURE: the template geometry the renderer uses (so a plan can locate each element's KEY
 * content in composition pixels) and the validator that measures a plan against the real per-frame person silhouette.
 */
import {speakerFrameAt, speakerFrameOffset, type SpeakerFrameLike} from './stageMotion.ts';

export type LayeredTemplate = 'photo_ken_burns' | 'photo_stack_reveal' | 'device_frame' | 'chat_bubbles';
export type LayeredRect = {x: number; y: number; w: number; h: number};
export type LayeredMark = {kind: 'ring' | 'cross'; at: number; x: number; y: number; size: number; color: string; followsDeviceScroll: boolean};
export type LayeredElement = {
  id: string;
  template: LayeredTemplate;
  start: number;
  end: number;
  rect: LayeredRect;
  design: {w: number; h: number};
  crop: {x: number; y: number; w: number; h: number};
  enter: 'slide_left' | 'slide_right' | 'rise' | 'scale_in' | 'fade';
  exit: 'fade' | 'slide_left' | 'slide_right' | 'sink';
  tiltDeg: number;
  cornerPx: number;
  shadow: boolean;
  props: Record<string, unknown>;
  marks: LayeredMark[];
  /** seconds the template's clock runs before the element appears (hides a blank lead-in) */
  leadSec?: number;
};
/** the recessed-plane treatment: behind assets at assetOpacity (subtle, readable), the person with a soft separation shadow */
export type LayeredDepth = {assetOpacity: number; personShadowPx: number; personShadowAlpha: number};
/** 2026-12-07 P3: 0.97 (P2's 0.92 read slightly translucent; the reference's panels are opaque, its depth comes from the person in front + light). */
export const LAYERED_DEPTH_DEFAULT: LayeredDepth = {assetOpacity: 0.97, personShadowPx: 28, personShadowAlpha: 0.32};
/**
 * 2026-12-07 P3: the default room level for a layered explainer (subjectStage.room). The reference separates its speaker by LIGHT: its room sits at ~0.85x the face luminance for
 * the whole video. P2's cream wall was ~2.2-2.4x the face. 0.82 pulls the wall down 18 % (measured room/face 2.36 -> 1.94) and keeps it a natural wall; 0.74 (1.75) turned the
 * cream wall olive / muddy. Saturation untouched (skin and room colour as shot). Never applied to the person.
 */
export const LAYERED_ROOM_DEFAULT = {brightness: 0.82, saturate: 1} as const;
export type LayeredDesign = {kind: 'layered'; layer: 'behind'; dependsOnMatte: true; elements: LayeredElement[]; depth?: LayeredDepth};

/** native design size of every full-frame template */
export const DESIGN = {w: 1080, h: 1920} as const;
/** ProductDeviceFrame (phone) geometry at DESIGN size: the device box and its screen (mirrors the template's own constants) */
export function deviceGeometry(): {device: LayeredRect; screen: LayeredRect} {
  const frameW = DESIGN.w * 0.62, frameH = Math.min(DESIGN.h * 0.7, frameW * 2.05), chrome = frameW * 0.035;
  const left = (DESIGN.w - frameW) / 2, top = DESIGN.h * 0.38 - frameH / 2;
  return {device: {x: left, y: top, w: frameW, h: frameH}, screen: {x: left + chrome, y: top + chrome * 2.4, w: frameW - 2 * chrome, h: frameH - chrome * 3.4}};
}
/** PhotoStackReveal card rects at DESIGN size (STACK_REVEAL_RECTS) */
export const STACK_CARDS: readonly LayeredRect[] = [0.12, 0.39, 0.66].map(y => ({x: 0.14 * DESIGN.w, y: y * DESIGN.h, w: 0.72 * DESIGN.w, h: 0.23 * DESIGN.h}));
/**
 * ChatConversationBubbles row geometry at DESIGN size, WITH the template's own greedy word wrap (mirrors FONT_H 0.022 / LINE_H 1.32 / PAD_X 0.85 / PAD_Y 0.55 / AVG_GLYPH 0.56 /
 * CHAT_MAX_WIDTH / gap 0.022 h / first row 0.07 h). P1 defect fix: P1 assumed every message is one line, so a wrapped message pushed the last bubble out of the crop.
 * A number = that many single-line messages (the old call shape).
 */
export const CHAT_MAX_WIDTH = {left: 0.48, right: 0.58} as const;
export function chatWrapLines(text: string, maxChars: number): number {
  let lines = 0, len = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = len + (len ? 1 : 0) + word.length;
    if (len && next > maxChars) { lines += 1; len = word.length; } else len = next;
  }
  return lines + (len ? 1 : 0) || 1;
}
export function chatRows(messages: number | ReadonlyArray<{side: 'left' | 'right'; text: string}>): LayeredRect[] {
  const list = typeof messages === 'number' ? Array.from({length: messages}, () => ({side: 'left' as const, text: 'x'})) : messages;
  const font = DESIGN.h * 0.022, lineH = font * 1.32, padX = font * 0.85, padY = font * 0.55, gap = DESIGN.h * 0.022;
  let top = DESIGN.h * 0.07;
  return list.map(m => {
    const maxChars = Math.max(6, Math.floor((DESIGN.w * CHAT_MAX_WIDTH[m.side] - 2 * padX) / (font * 0.56)));
    const h = chatWrapLines(m.text, maxChars) * lineH + 2 * padY;
    const r = {x: DESIGN.w * 0.03, y: top, w: DESIGN.w * 0.94, h};
    top += h + gap;
    return r;
  });
}

/** a design-space rect of an element mapped to composition px (the element's crop scaled into its rect) */
export function toCanvas(el: Pick<LayeredElement, 'rect' | 'crop'>, r: LayeredRect, canvas: {w: number; h: number}): LayeredRect {
  const rx = el.rect.x * canvas.w, ry = el.rect.y * canvas.h, s = (el.rect.w * canvas.w) / el.crop.w;
  return {x: rx + (r.x - el.crop.x) * s, y: ry + (r.y - el.crop.y) * s, w: r.w * s, h: r.h * s};
}

/** the KEY content of an element in composition px: the content that must stay readable (photo = the whole card; stack = the cards; device = the screen's chart card; chat = the bubbles) */
export function keyRects(el: LayeredElement, canvas: {w: number; h: number}): LayeredRect[] {
  const whole = {x: el.rect.x * canvas.w, y: el.rect.y * canvas.h, w: el.rect.w * canvas.w, h: el.rect.h * canvas.h};
  if (el.template === 'photo_ken_burns') return [whole];
  if (el.template === 'photo_stack_reveal') {
    // only the cards inside the crop are on screen (clipped to it)
    const c = el.crop;
    return STACK_CARDS.map(k => ({x: Math.max(k.x, c.x), y: Math.max(k.y, c.y), w: Math.min(k.x + k.w, c.x + c.w) - Math.max(k.x, c.x), h: Math.min(k.y + k.h, c.y + c.h) - Math.max(k.y, c.y)}))
      .filter(k => k.w > 0 && k.h > 0).map(k => toCanvas(el, k, canvas));
  }
  if (el.template === 'device_frame') {
    const {screen} = deviceGeometry();
    const key = el.props.keyContentImageFrac as {y0: number; y1: number} | undefined; // vertical band of the screenshot that carries the point (fractions of the image)
    const imgH = Number(el.props.imageHeightDesignPx ?? screen.h);
    const r = key ? {x: screen.x, y: screen.y + key.y0 * imgH, w: screen.w, h: (key.y1 - key.y0) * imgH} : screen;
    return [toCanvas(el, r, canvas)];
  }
  const msgs = Array.isArray(el.props.messages) ? (el.props.messages as Array<{side: 'left' | 'right'; text: string}>) : 1;
  return chatRows(msgs).map(r => toCanvas(el, r, canvas));
}

export type Silhouette = {rowStep: number; frames: Array<Array<[number, number] | null>>};
/** share of a rect NOT covered by the person on one frame (row-band x-extent model of the matte) */
export function visibleFraction(r: LayeredRect, sil: Silhouette, frame: number): number {
  const rows = sil.frames[Math.min(sil.frames.length - 1, Math.max(0, frame))] ?? [];
  let covered = 0, total = 0;
  for (let y = Math.max(0, Math.floor(r.y)); y < r.y + r.h; y += sil.rowStep) {
    const ext = rows[Math.floor(y / sil.rowStep)];
    const wRow = r.w;
    total += wRow;
    if (ext) covered += Math.max(0, Math.min(r.x + r.w, ext[1]) - Math.max(r.x, ext[0]));
  }
  return total > 0 ? 1 - covered / total : 1;
}

export type LayeredCheck = {rule: string; ok: boolean; detail: string};
/**
 * The P1 acceptance rules a plan can be checked against BEFORE rendering: hold >= 1 s, <= 2 elements at once, element runtime share <= 60 %, every element inside the canvas and
 * above the caption band, the key content of every element >= 80 % visible (person in front) on every frame it is focused (its first frame + 10 frames entry to its exit start).
 */
export function validateLayered(elements: readonly LayeredElement[], o: {fps: number; durationSec: number; canvas: {w: number; h: number}; captionTopPx: number; silhouette: Silhouette}): {checks: LayeredCheck[]; perElement: Array<{id: string; minKeyVisible: number; meanKeyVisible: number}>} {
  const checks: LayeredCheck[] = [];
  const minHold = Math.min(...elements.map(e => e.end - e.start));
  checks.push({rule: 'hold >= 1.0 s', ok: minHold >= 1, detail: `shortest ${minHold.toFixed(2)} s`});
  let maxAt = 0;
  for (let f = 0; f < o.durationSec * o.fps; f += 1) { const t = f / o.fps; maxAt = Math.max(maxAt, elements.filter(e => t >= e.start && t < e.end).length); }
  checks.push({rule: '<= 2 assets at once', ok: maxAt <= 2, detail: `max ${maxAt}`});
  const covered = new Set<number>();
  for (const e of elements) for (let f = Math.round(e.start * o.fps); f < Math.round(e.end * o.fps); f += 1) covered.add(f);
  const share = covered.size / (o.durationSec * o.fps);
  checks.push({rule: 'asset runtime <= 60 %', ok: share <= 0.6, detail: `${(share * 100).toFixed(1)} %`});
  const inside = elements.every(e => e.rect.x >= 0 && e.rect.y >= 0 && e.rect.x + e.rect.w <= 1 && (e.rect.y + e.rect.h) * o.canvas.h <= o.captionTopPx);
  checks.push({rule: 'inside the canvas and above the caption band', ok: inside, detail: elements.map(e => `${e.id}: y ${Math.round(e.rect.y * o.canvas.h)}-${Math.round((e.rect.y + e.rect.h) * o.canvas.h)}`).join(', ')});
  const perElement = elements.map(e => {
    const keys = keyRects(e, o.canvas);
    let min = 1, sum = 0, n = 0;
    for (let f = Math.round(e.start * o.fps) + 10; f < Math.round(e.end * o.fps) - 8; f += 1) {
      const area = keys.reduce((s, k) => s + k.w * k.h, 0);
      const vis = keys.reduce((s, k) => s + visibleFraction(k, o.silhouette, f) * k.w * k.h, 0) / Math.max(1, area);
      min = Math.min(min, vis); sum += vis; n += 1;
    }
    return {id: e.id, minKeyVisible: +min.toFixed(3), meanKeyVisible: +(sum / Math.max(1, n)).toFixed(3)};
  });
  checks.push({rule: 'key content >= 80 % visible on every focused frame', ok: perElement.every(p => p.minKeyVisible >= 0.8), detail: perElement.map(p => `${p.id} min ${(p.minKeyVisible * 100).toFixed(1)} %`).join(', ')});
  return {checks, perElement};
}

/**
 * The person silhouette as it appears ON SCREEN under the stage's speaker frames (push-in / reposition / split window): each row band is mapped through the frame's scale and
 * focus and clipped to its window (outside the window there is no person). Frames with no speaker frame are returned unchanged. Pure.
 */
export function framedSilhouette(sil: Silhouette, speakerFrames: readonly SpeakerFrameLike[] | undefined, fps: number, canvas: {w: number; h: number}): Silhouette {
  if (!speakerFrames?.length) return sil;
  const {w: W, h: H} = canvas;
  return {rowStep: sil.rowStep, frames: sil.frames.map((rows, f) => {
    const s = speakerFrameAt(speakerFrames, f / fps);
    if (s.progress <= 0) return rows;
    const bx = s.box.x * W, by = s.box.y * H, bw = s.box.w * W, bh = s.box.h * H;
    return rows.map((_, r) => {
      const y = r * sil.rowStep;
      if (y < by || y >= by + bh) return null;
      const {tx, ty} = speakerFrameOffset(s, W, H);
      const ext = rows[Math.floor((y - by - ty) / s.scale / sil.rowStep)];
      if (!ext) return null;
      const x0 = Math.max(bx, bx + tx + ext[0] * s.scale), x1 = Math.min(bx + bw, bx + tx + ext[1] * s.scale);
      return x1 > x0 ? [x0, x1] as [number, number] : null;
    });
  })};
}
