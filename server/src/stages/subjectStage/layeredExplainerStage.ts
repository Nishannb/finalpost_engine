/**
 * LAYERED EXPLAINER on a production Subject Stage (2026-12-08 P4, experimental; behind POLISH_LAYERED_EXPLAINER_ASSETS, default OFF).
 *
 * After the stage is built and the creator's answers are bound, this adds the layered explainer to the EXISTING payload (no second stage, no second renderer):
 *   1. the uploads placed by purpose (layeredAssetPlacement), never over the stage's own compositions or cutaways;
 *   2. the P3 room level (unless the payload already sets one);
 *   3. the captions from the shared kinetic typography engine per region (layeredKineticCaptions), outside the stage's own text windows.
 * No model call: the Composer runs with its deterministic direction here (the edit's Director call is not repeated for these regions).
 */
import type {DirectorCall} from '../kinetic/director.ts';
import type {KineticIdentity} from '../kinetic/presetIdentity.ts';
import {LAYERED_ROOM_DEFAULT} from './layeredComposition.ts';
import {placementAssetsFromBrief, planLayeredPlacement, unresolvedUploads, type LayeredPlan} from './layeredAssetPlacement.ts';
import {planLayeredKineticCaptions, type LayeredKineticResult} from './layeredKineticCaptions.ts';

type Win = {start: number; end: number};
type PayloadLike = {spans: ReadonlyArray<{start: number; end: number; design?: {kind?: string; elements?: unknown[]} | null}>; speakerFrames?: ReadonlyArray<unknown>; room?: unknown; [k: string]: unknown};

/** the stage's own compositions that draw text / pictures (not restrained, not layered): the layered explainer never covers them */
export function stageOwnedWindows(spans: PayloadLike['spans']): Win[] {
  return spans.filter(s => s.design && s.design.kind !== 'restrained' && s.design.kind !== 'layered').map(s => ({start: s.start, end: s.end}));
}

/** source-fraction box -> composition fractions under the fullscreen cover crop (object-position `pos`, CSS semantics; the Kinetic V2 fit is FULLSCREEN_OBJECT_POSITION) */
export function coverBoxToComposition(box: {x: number; y: number; w: number; h: number}, src: {w: number; h: number}, out: {w: number; h: number}, pos: {x: number; y: number} = {x: 0.5, y: 0.5}): {x: number; y: number; w: number; h: number} {
  const s = Math.max(out.w / src.w, out.h / src.h);
  const ox = (src.w * s - out.w) * pos.x, oy = (src.h * s - out.h) * pos.y;
  const x0 = Math.max(0, (box.x * src.w * s - ox) / out.w), y0 = Math.max(0, (box.y * src.h * s - oy) / out.h);
  const x1 = Math.min(1, ((box.x + box.w) * src.w * s - ox) / out.w), y1 = Math.min(1, ((box.y + box.h) * src.h * s - oy) / out.h);
  return {x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0)};
}

export async function composeLayeredExplainerStage<P extends PayloadLike, C extends Win>(input: {
  payload: P;
  cutaways: readonly C[];
  brief: Parameters<typeof placementAssetsFromBrief>[0];
  assetById: Parameters<typeof placementAssetsFromBrief>[1];
  captionWords: ReadonlyArray<{text: string; start: number; end: number}>;
  durationSec: number; fps: number; width: number; height: number;
  speakerBox: {x: number; y: number; w: number; h: number};
  identity?: KineticIdentity;
  plate?: {luminance?: number; color?: string; grid?: ArrayLike<number>};
  zoomTriggers?: ReadonlyArray<{start: number; end: number; scale: number; focus?: {x: number; y: number}}>;
  director?: DirectorCall | null;
}): Promise<{applied: boolean; payload: P; cutaways: Array<C | LayeredPlan['cutaways'][number]>; placement: LayeredPlan; captions: LayeredKineticResult | null; warnings: string[]}> {
  const owned = stageOwnedWindows(input.payload.spans);
  const assets = placementAssetsFromBrief(input.brief, input.assetById);
  const planned = planLayeredPlacement({assets, words: input.captionWords, durationSec: input.durationSec, canvas: {w: input.width, h: input.height}, occupied: [...owned, ...input.cutaways]});
  const placement: LayeredPlan = {...planned, unused: [...unresolvedUploads(input.brief as never, input.assetById), ...planned.unused]};
  // 2026-12-08 owner decision (release): nothing placed (every request skipped, or every upload unavailable) is STILL a Layered Explainer edit: the stage is unchanged
  // (no placements, no room level) and its captions still come from the shared kinetic engine, full-frame over the talking head. No caption region at all = not applied.
  const nothingPlaced = placement.placements.length === 0;
  const cutaways = [...input.cutaways, ...placement.cutaways].sort((a, b) => a.start - b.start);
  const spans = [...input.payload.spans, ...placement.spans].sort((a, b) => a.start - b.start);
  const speakerFrames = [...((input.payload.speakerFrames ?? []) as never[]), ...placement.speakerFrames];
  const stage = {spans, cutaways, speakerFrames, ownedWindows: owned};
  const captions = await planLayeredKineticCaptions({captionWords: input.captionWords, fps: input.fps, width: input.width, height: input.height, durationSec: input.durationSec,
    speakerBox: input.speakerBox, stage: stage as never, ...(input.identity ? {identity: input.identity} : {}), ...(input.plate ? {plate: input.plate} : {}),
    ...(input.zoomTriggers ? {zoomTriggers: input.zoomTriggers} : {}), director: input.director ?? null});
  if (captions.regions.length === 0) {
    return {applied: false, payload: input.payload, cutaways: [...input.cutaways], placement, captions, warnings: [`layered_explainer:not_applied:no_caption_regions,placed:${placement.placements.length}`]};
  }
  const payload = (nothingPlaced
    ? {...input.payload, kineticCaptions: captions.regions}
    : {...input.payload, spans, ...(speakerFrames.length ? {speakerFrames} : {}), room: input.payload.room ?? {...LAYERED_ROOM_DEFAULT}, kineticCaptions: captions.regions}) as P;
  const r = captions.report;
  const warnings = [
    ...(nothingPlaced ? [`layered_explainer:captions_only:no_asset_placed,uploads:${assets.length}`] : []),
    `layered_explainer:placed:${placement.placements.length},unused:${placement.unused.length},uploads:${assets.length}`,
    ...placement.unused.slice(0, 8).map(u => `layered_explainer:unused:${u.slotId}:${u.reason.slice(0, 80)}`),
    `layered_explainer:captions:kinetic=${r.kineticWords},basic_broll=${r.basicWords},stage=${r.stageWords},basic_fallback=${r.basicFallbackWords},regions=${captions.regions.length}`,
  ];
  return {applied: true, payload, cutaways, placement, captions, warnings};
}
