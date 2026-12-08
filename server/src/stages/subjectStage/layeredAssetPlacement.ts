/**
 * LAYERED EXPLAINER ASSET PLACEMENT (2026-12-08 P4, experimental; behind POLISH_LAYERED_EXPLAINER_ASSETS, default OFF).
 *
 * The creator's uploads (answers to the layered asset brief, stages/subjectStage/layeredAssetRequests.ts) become the edit's compositions, each by its PURPOSE:
 *   analytics / document / proof / payment   -> split screen (speaker below, the evidence large above) or a panel behind the speaker
 *   chat screenshots                          -> a chat panel behind the speaker (the creator's real screenshot as an image; never re-drawn bubbles) or split screen
 *   app / website screenshots                 -> split screen or behind-speaker panel
 *   photos / clips / products                 -> full-frame B-roll (Basic captions) or a behind-speaker card
 *   logos / people                            -> a card behind the speaker
 * TIMING comes from the narration: each asset is anchored on the word its request names inside its section (else the section start) and held while the section talks about it.
 * Nothing is placed to fill time: an asset with no free time in its section is reported unused, with the reason. Nothing is ever invented (only uploaded files are placed).
 * Pure and deterministic (no I/O, no model call). Output = the existing Subject Stage contract: layered spans + cutaways + speaker frames (the P2 renderer, unchanged).
 */
import {DESIGN, LAYERED_DEPTH_DEFAULT, type LayeredElement, type LayeredRect} from './layeredComposition.ts';

export type PlacementUse = 'split_screen' | 'behind_speaker' | 'full_frame_broll';
export type PlacementAsset = {
  slotId: string;
  groupId: string;
  category: string;
  /** the request's intended use (layeredAssetRequests visualUse) */
  visualUse: string;
  label: string;
  url: string;
  mediaKind: 'image' | 'video';
  /** pixel size when known (local probe); unknown = treated as a landscape 4:3 photo */
  width?: number;
  height?: number;
  /** the section the request supports (output seconds) */
  startSec: number;
  endSec: number;
  essential: boolean;
  evidence: boolean;
};
export type Placement = {slotId: string; use: PlacementUse; start: number; end: number; compositionId: string; anchorWord?: string};
export type Unused = {slotId: string; reason: string};
export type LayeredPlan = {
  elements: LayeredElement[];
  spans: Array<{start: number; end: number; stage: 'S2'; motion: {kind: 'none'}; enter: 'hard_cut'; design: {kind: 'layered'; layer: 'behind'; dependsOnMatte: true; elements: LayeredElement[]; depth: typeof LAYERED_DEPTH_DEFAULT}}>;
  cutaways: Array<{start: number; end: number; assetUrl: string; mediaKind: 'image' | 'video'; enter: 'fade'; exit: 'fade'}>;
  speakerFrames: Array<{start: number; end: number; box: LayeredRect; scale: number; fx: number; fy: number; radius: number; transitionSec: number; ground?: string}>;
  placements: Placement[];
  unused: Unused[];
};

/** where each category may go, in preference order (the request's own visualUse is tried first when it is one of these) */
export const ELIGIBLE: Record<string, PlacementUse[]> = {
  analytics: ['split_screen', 'behind_speaker'],
  claim_evidence: ['split_screen', 'behind_speaker'],
  document: ['split_screen', 'behind_speaker'],
  transaction: ['behind_speaker', 'split_screen'],
  chat: ['behind_speaker', 'split_screen'],
  app_interface: ['split_screen', 'behind_speaker'],
  website: ['behind_speaker', 'split_screen'],
  before_after: ['split_screen'],
  product_photo: ['full_frame_broll', 'behind_speaker'],
  context_photo: ['full_frame_broll', 'behind_speaker'],
  person_photo: ['behind_speaker'],
  logo: ['behind_speaker'],
};
const USE_OF_VISUAL: Record<string, PlacementUse> = {split_screen: 'split_screen', behind_speaker: 'behind_speaker', chat_panel: 'behind_speaker', device_frame: 'split_screen', logo_card: 'behind_speaker', full_frame_broll: 'full_frame_broll'};

/** timing rules (seconds) */
export const RULES = {
  openingSec: 1.0, // nothing over the first second (the speaker is established first)
  cutawayOpeningSec: 2.0,
  gapSec: 0.4, // between two compositions
  minHold: {split_screen: 1.8, behind_speaker: 2.0, full_frame_broll: 1.6} as Record<PlacementUse, number>,
  maxHold: {split_screen: 4.5, behind_speaker: 4.5, full_frame_broll: 3.2} as Record<PlacementUse, number>,
  maxCutawayShare: 0.35,
  splitLeadSec: 0.45, // the speaker frame moves first, then the evidence rises into the band
  splitTransitionSec: 0.7,
  /** a sibling with no room after its anchor may lead the anchor by at most this much */
  siblingLeadSec: 4,
};
/** split-screen geometry (P2, measured on the reference footage): the band above SPLIT_TOP belongs to the evidence; fy keeps the head under the seam */
export const SPLIT = {topPx: 845, fy: 0.543, ground: '#14161A'} as const;
/** behind-speaker panel band (px): panels sit in the upper band and never reach the caption band below */
export const BEHIND_BAND = {top: 90, maxBottom: 780, side: 60} as const;

const GENERIC = new Set(['screenshot', 'screenshots', 'analytics', 'photo', 'photos', 'clip', 'clips', 'chat', 'payment', 'website', 'page', 'app', 'proof', 'logo', 'before', 'after', 'pair', 'document', 'product', 'roll', 'b-roll', 'of', 'the', 'and', 'for']);
const clean = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** the word the request names (the part of its label after ':' or the label's own content words), first spoken inside the section */
export function anchorWord(asset: Pick<PlacementAsset, 'label' | 'startSec' | 'endSec'>, words: ReadonlyArray<{text: string; start: number}>): {text: string; start: number} | undefined {
  const label = asset.label.replace(/\(.*?\)/g, ' ').replace(/^proof:\s*/i, '');
  const after = label.includes(':') ? label.slice(label.indexOf(':') + 1) : label;
  // the explicit term after ':' ("Payment screenshot: qr") counts from 2 letters; free label words from 4
  const cues = after.split(/\s+/).map(clean).filter(t => t.length >= (label.includes(':') ? 2 : 4) && !GENERIC.has(t));
  if (!cues.length) return undefined;
  return words.find(w => w.start >= asset.startSec - 0.05 && w.start < asset.endSec && cues.some(c => clean(w.text).startsWith(c.length <= 4 ? c : c.slice(0, c.length - 1))));
}

/** `group` / `use`: a group's next full-frame B-roll may follow its previous one with no gap (consecutive B-roll, no talking-head blink between them) */
type Busy = {start: number; end: number; group?: string; use?: PlacementUse};
const free = (busy: readonly Busy[], a: number, b: number, chain?: {group: string; use: PlacementUse}) =>
  !busy.some(x => !(chain && chain.use === 'full_frame_broll' && x.group === chain.group && x.use === chain.use && Math.abs(x.end - a) < 1e-6) && a < x.end + RULES.gapSec - 1e-6 && x.start - RULES.gapSec < b - 1e-6);
/** the first free interval of at least `min` s inside [a, b), capped at `max` */
function fit(busy: readonly Busy[], a: number, b: number, min: number, max: number, chain?: {group: string; use: PlacementUse}): Busy | null {
  let s = a;
  for (let guard = 0; guard < 50 && s + min <= b; guard++) {
    const e = Math.min(b, s + max);
    if (free(busy, s, e, chain)) return {start: s, end: e};
    // shorten to the next obstacle, or jump past it
    const next = busy.filter(x => x.end + RULES.gapSec > s).sort((p, q) => p.start - q.start)[0];
    if (!next) return null;
    if (next.start - RULES.gapSec - s >= min - 1e-6 && free(busy, s, next.start - RULES.gapSec, chain)) return {start: s, end: next.start - RULES.gapSec};
    s = Math.max(s + 0.05, next.end + RULES.gapSec);
  }
  return null;
}

/** the panel rect (canvas px) for an image of aspect a, inside a band */
function panelRect(aspect: number, band: {top: number; bottom: number; side: number}, W: number): LayeredRect {
  const maxW = W - 2 * band.side, maxH = band.bottom - band.top;
  let w = maxW, h = w / aspect;
  if (h > maxH) { h = maxH; w = h * aspect; }
  return {x: (W - w) / 2, y: band.top + (maxH - h) / 2, w, h};
}

export function planLayeredPlacement(input: {assets: readonly PlacementAsset[]; words: ReadonlyArray<{text: string; start: number; end: number}>; durationSec: number; canvas?: {w: number; h: number};
  /** windows already taken by the stage's own compositions (its text cards, its cutaways): nothing is placed over them */
  occupied?: ReadonlyArray<{start: number; end: number}>}): LayeredPlan {
  const W = input.canvas?.w ?? DESIGN.w, H = input.canvas?.h ?? DESIGN.h, dur = input.durationSec;
  const busy: Busy[] = (input.occupied ?? []).map(o => ({start: o.start, end: o.end}));
  const placements: Placement[] = [];
  const unused: Unused[] = [];
  const elements: LayeredElement[] = [];
  const cutaways: LayeredPlan['cutaways'] = [];
  const splitWindows: Array<{start: number; end: number; elements: LayeredElement[]}> = [];
  const behindGroups: LayeredElement[][] = [];
  let cutawaySec = 0;
  // priority: essential evidence first, then evidence, then the rest; earlier sections first; group siblings stay in order
  const order = [...input.assets].sort((a, b) => Number(b.essential) - Number(a.essential) || Number(b.evidence) - Number(a.evidence) || a.startSec - b.startSec || a.slotId.localeCompare(b.slotId));
  const groupNext = new Map<string, number>(); // a group's next free start (siblings run one after another)
  const seenUrl = new Map<string, string>(); // P5: one file is shown once (the same upload answering two requests)
  for (const a of order) {
    // P5: a category the request planner never produces is refused, never guessed into a composition
    if (!ELIGIBLE[a.category]) { unused.push({slotId: a.slotId, reason: `unknown asset category "${a.category}": not placed`}); continue; }
    const dupOf = seenUrl.get(a.url.trim());
    if (dupOf) { unused.push({slotId: a.slotId, reason: `duplicate upload: the same file already answers ${dupOf}`}); continue; }
    seenUrl.set(a.url.trim(), a.slotId);
    const uses0 = ELIGIBLE[a.category]!;
    const preferred = USE_OF_VISUAL[a.visualUse];
    let uses = preferred && uses0.includes(preferred) ? [preferred, ...uses0.filter(u => u !== preferred)] : uses0;
    if (a.mediaKind === 'video') uses = uses.filter(u => u === 'full_frame_broll');
    const aspect = a.width && a.height ? a.width / a.height : 4 / 3;
    // suitability: a tall screenshot is too narrow as a behind-speaker panel (< 400 px wide): split screen first
    if (aspect < 0.8 && uses.includes('split_screen')) uses = ['split_screen', ...uses.filter(u => u !== 'split_screen')];
    if (!uses.length) { unused.push({slotId: a.slotId, reason: 'no composition accepts this media kind for its category'}); continue; }
    const anchor = anchorWord(a, input.words);
    const sectionEnd = Math.min(dur, a.endSec);
    let placed = false;
    for (const use of uses) {
      const open = use === 'full_frame_broll' ? RULES.cutawayOpeningSec : RULES.openingSec;
      const lead = use === 'split_screen' ? RULES.splitLeadSec : 0;
      const start0 = Math.max(open, a.startSec, groupNext.get(a.groupId) ?? 0, (anchor?.start ?? a.startSec) - 0.1 - lead);
      if (use === 'full_frame_broll' && cutawaySec + RULES.minHold.full_frame_broll > RULES.maxCutawayShare * dur) continue;
      // after its anchor (and its previous sibling) first; else up to RULES.siblingLeadSec BEFORE the anchor (the build-up to the word it supports), never earlier
      const slot = fit(busy, start0, sectionEnd, RULES.minHold[use] + lead, RULES.maxHold[use] + lead, {group: a.groupId, use})
        ?? fit(busy, Math.max(open, a.startSec, (anchor?.start ?? a.startSec) - RULES.siblingLeadSec - lead), sectionEnd, RULES.minHold[use] + lead, RULES.maxHold[use] + lead, {group: a.groupId, use});
      if (!slot) continue;
      const id = `${a.slotId}`;
      if (use === 'full_frame_broll') {
        const end = Math.min(slot.end, slot.start + Math.max(RULES.minHold.full_frame_broll, RULES.maxCutawayShare * dur - cutawaySec));
        cutaways.push({start: +slot.start.toFixed(3), end: +end.toFixed(3), assetUrl: a.url, mediaKind: a.mediaKind, enter: 'fade', exit: 'fade'});
        cutawaySec += end - slot.start;
        busy.push({start: slot.start, end, group: a.groupId, use});
        placements.push({slotId: a.slotId, use, start: +slot.start.toFixed(3), end: +end.toFixed(3), compositionId: `cut-${cutaways.length}`, ...(anchor ? {anchorWord: anchor.text} : {})});
      } else {
        const split = use === 'split_screen';
        const band = split ? {top: 30, bottom: SPLIT.topPx - 30, side: 60} : {top: BEHIND_BAND.top, bottom: BEHIND_BAND.maxBottom, side: BEHIND_BAND.side};
        const r = panelRect(aspect, band, W);
        const design = {w: 1000, h: Math.round(1000 / aspect)};
        const el: LayeredElement = {
          id, template: 'photo_ken_burns', start: +(slot.start + lead).toFixed(3), end: +slot.end.toFixed(3),
          rect: {x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H}, design, crop: {x: 0, y: 0, w: design.w, h: design.h},
          enter: split ? 'rise' : 'slide_left', exit: 'fade', tiltDeg: 0, cornerPx: 24, shadow: true,
          // screenshots stay whole and readable: almost no push-in, no accent bar; photos get the usual gentle Ken Burns
          props: {imageSrc: a.url, zoomTo: a.evidence ? 1.05 : 1.1, accentBar: false}, marks: [],
        };
        elements.push(el);
        busy.push({start: slot.start, end: slot.end});
        if (split) {
          const w = splitWindows.find(x => x.end + 1.2 >= slot.start && slot.end + 1.2 >= x.start);
          if (w) { w.start = Math.min(w.start, slot.start); w.end = Math.max(w.end, slot.end); w.elements.push(el); } else splitWindows.push({start: slot.start, end: slot.end, elements: [el]});
        } else behindGroups.push([el]);
        placements.push({slotId: a.slotId, use, start: el.start, end: el.end, compositionId: split ? 'split' : `behind-${behindGroups.length}`, ...(anchor ? {anchorWord: anchor.text} : {})});
      }
      // siblings run one after another; a B-roll sibling may follow its B-roll immediately (consecutive full-frame segments)
      const lastEnd = use === 'full_frame_broll' ? cutaways[cutaways.length - 1]!.end : slot.end;
      groupNext.set(a.groupId, use === 'full_frame_broll' ? lastEnd : lastEnd + RULES.gapSec);
      placed = true;
      break;
    }
    if (!placed) unused.push({slotId: a.slotId, reason: `no free time for ${uses.join(' / ')} inside its section ${a.startSec.toFixed(1)}-${sectionEnd.toFixed(1)} s`});
  }
  // inside one split window the band is never empty between two pieces of evidence: each holds until the next one rises
  for (const w of splitWindows) {
    const els = w.elements.sort((p, q) => p.start - q.start);
    for (let i = 0; i + 1 < els.length; i++) {
      const next = els[i + 1]!;
      if (next.start > els[i]!.end) {
        els[i]!.end = next.start;
        const pl = placements.find(p => p.slotId === els[i]!.id);
        if (pl) pl.end = next.start;
      }
    }
  }
  const depth = {...LAYERED_DEPTH_DEFAULT};
  const span = (start: number, end: number, els: LayeredElement[]) => ({start: +start.toFixed(3), end: +end.toFixed(3), stage: 'S2' as const, motion: {kind: 'none' as const}, enter: 'hard_cut' as const,
    design: {kind: 'layered' as const, layer: 'behind' as const, dependsOnMatte: true as const, elements: els, depth}});
  const speakerFrames: LayeredPlan['speakerFrames'] = splitWindows.map(w => ({start: +w.start.toFixed(3), end: +Math.min(dur + 2, w.end + RULES.splitTransitionSec * 0.5).toFixed(3),
    box: {x: 0, y: SPLIT.topPx / H, w: 1, h: (H - SPLIT.topPx) / H}, scale: 1, fx: 0.5, fy: SPLIT.fy, radius: 0, transitionSec: RULES.splitTransitionSec, ground: SPLIT.ground}));
  const spans = [...splitWindows.map((w, i) => span(w.start, speakerFrames[i]!.end, w.elements)), ...behindGroups.map(g => span(g[0]!.start, g[0]!.end, g))].sort((a, b) => a.start - b.start);
  return {elements, spans, cutaways: cutaways.sort((a, b) => a.start - b.start), speakerFrames, placements: placements.sort((a, b) => a.start - b.start), unused};
}

/**
 * The creator's answered brief as placement input: every UPLOADED slot of a layered brief (skipped / still-needed slots place nothing), with its upload's url and local size.
 * `assetById` = userAssetId -> {url, mediaKind, width, height} (analyze's userAssetIdByUrl + the local probe). Essential = its request group was essential.
 */
export function placementAssetsFromBrief(
  brief: {slots: ReadonlyArray<{id: string; label: string; status: string; userAssetId?: string; startSec: number; endSec: number; groupId?: string; required?: boolean; category?: string; visualUse?: string; evidence?: boolean}>},
  assetById: ReadonlyMap<string, {url: string; mediaKind: 'image' | 'video'; width?: number; height?: number}>,
): PlacementAsset[] {
  const essentialGroups = new Set(brief.slots.filter(s => s.required && s.groupId).map(s => s.groupId!));
  return brief.slots.flatMap(s => {
    const asset = s.status === 'uploaded' && s.userAssetId ? assetById.get(s.userAssetId) : undefined;
    if (!asset || !s.category) return [];
    return [{slotId: s.id, groupId: s.groupId ?? s.id, category: s.category, visualUse: s.visualUse ?? 'behind_speaker', label: s.label.replace(/\s*\(\d+ of \d+\)$/, ''), url: asset.url, mediaKind: asset.mediaKind,
      ...(asset.width ? {width: asset.width} : {}), ...(asset.height ? {height: asset.height} : {}), startSec: s.startSec, endSec: s.endSec, essential: essentialGroups.has(s.groupId ?? s.id), evidence: Boolean(s.evidence)}];
  });
}

/**
 * P5: uploads the brief marks `uploaded` that cannot become a placement asset, with the reason (they used to disappear silently): the file did not reach the engine (missing /
 * unreadable at intake, so it has no engine asset id) or the slot carries no category.
 */
export function unresolvedUploads(
  brief: {slots: ReadonlyArray<{id: string; status: string; userAssetId?: string; category?: string}>},
  assetById: ReadonlyMap<string, unknown>,
): Unused[] {
  return brief.slots.filter(s => s.status === 'uploaded').flatMap(s => {
    if (!s.userAssetId || !assetById.has(s.userAssetId)) return [{slotId: s.id, reason: 'file unavailable: the upload did not reach the engine (missing or unreadable at intake)'}];
    if (!s.category) return [{slotId: s.id, reason: 'no asset category on the request: not placed'}];
    return [];
  });
}
