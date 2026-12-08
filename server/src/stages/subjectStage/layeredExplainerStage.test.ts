/**
 * The layered explainer on a production Subject Stage payload (2026-12-08 P4): offline (director null, fetch refused), the 90 s script fixture.
 */
import {readFileSync} from 'node:fs';
import {describe, expect, it, vi} from 'vitest';
import {composeLayeredExplainerStage, coverBoxToComposition, stageOwnedWindows} from './layeredExplainerStage.ts';
import {layeredExplainerAssetBrief} from './layeredAssetRequests.ts';
import {applyLabeledAssetBindings} from '../broll/labeledAssetBrief.ts';
import {script90sWords} from './fixtures/layeredExplainer90s.ts';
import {stageCaptionModeAt} from './stageMotion.ts';

const words = script90sWords();

describe('coverBoxToComposition', () => {
  it('a 16:9 source under a 9:16 cover crop: scaled by 16/9, the overflow split by the object position', () => {
    const b = coverBoxToComposition({x: 0.40625, y: 0, w: 0.1875, h: 1}, {w: 1920, h: 1080}, {w: 1080, h: 1920});
    expect(b.x).toBeCloseTo(220 / 1080, 4); // 0.40625*3413.3 - 1166.7
    expect(b.w).toBeCloseTo(640 / 1080, 4);
    expect(b.h).toBeCloseTo(1, 6);
  });
  it('a same-aspect source is the identity; object position only moves the overflow axis', () => {
    const b = coverBoxToComposition({x: 0.1, y: 0.2, w: 0.5, h: 0.6}, {w: 1080, h: 1920}, {w: 1080, h: 1920}, {x: 0.5, y: 0.42});
    for (const [k, v] of Object.entries({x: 0.1, y: 0.2, w: 0.5, h: 0.6})) expect(b[k as 'x']).toBeCloseTo(v, 9);
  });
});

describe('composeLayeredExplainerStage', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network refused in test'));
  const {brief} = layeredExplainerAssetBrief({words, outputDurationSec: 90});
  const groups = [...new Set(brief.slots.map(s => s.groupId))];
  const pick = brief.slots.filter(s => s.category === 'analytics' || s.category === 'context_photo').slice(0, 4);
  const assetById = new Map(pick.map((s, i) => [`ub_${i}`, {url: `staticFile:x${i}.${s.category === 'analytics' ? 'png' : 'jpg'}`, mediaKind: 'image' as const, width: 1200, height: 900}]));
  const answered = applyLabeledAssetBindings(brief, pick.map((s, i) => ({slotId: s.id, status: 'uploaded' as const, userAssetId: `ub_${i}`})), new Map());
  // the stage's own text card at 40-46 s (a designed, non-restrained span) and one restrained span
  const payload = {version: 1, styleId: 'subject_stage', matteUrl: 'm.webm', spans: [
    {start: 40, end: 46, stage: 'S4', design: {kind: 'title_card'}},
    {start: 60, end: 70, stage: 'S4', design: {kind: 'restrained'}},
  ]};
  const out = await composeLayeredExplainerStage({payload: payload as never, cutaways: [], brief: answered as never, assetById, captionWords: words, durationSec: 90, fps: 30, width: 1080, height: 1920,
    speakerBox: {x: 0.1, y: 0.3, w: 0.8, h: 0.7}, director: null});
  it('uses only the existing payload: its spans kept, the uploads added, the P3 room set, kinetic regions attached', () => {
    expect(groups.length).toBeGreaterThan(3);
    expect(out.payload.spans.filter(s => (s.design as {kind: string}).kind === 'title_card')).toHaveLength(1);
    expect(out.placement.placements.length).toBeGreaterThan(0);
    expect((out.payload as {room?: unknown}).room).toBeTruthy();
    expect((out.payload as {kineticCaptions?: unknown[]}).kineticCaptions?.length).toBeGreaterThan(0);
  });
  it('never covers the stage\'s own composition: no placement and no kinetic window inside 40-46 s', () => {
    expect(stageOwnedWindows(out.payload.spans)).toEqual([{start: 40, end: 46}]);
    for (const p of out.placement.placements) expect(p.end <= 40 || p.start >= 46).toBe(true);
    for (const t of [40.5, 43, 45.9]) expect(stageCaptionModeAt(out.payload as never, t)).not.toBe('kinetic');
    expect(out.captions!.report.stageWords).toBeGreaterThan(0);
  });
  it('Basic over every full-frame B-roll second; no network', () => {
    for (const c of out.cutaways) for (let t = c.start; t < c.end; t += 0.05) expect(stageCaptionModeAt(out.payload as never, t)).toBe('basic');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(out.warnings.some(w => w.startsWith('layered_explainer:captions:'))).toBe(true);
  });
});

describe('nothing placed = shared-engine captions only (owner decision 2026-12-08)', () => {
  it('uploads that cannot be placed (no usable file): the stage spans are untouched, no room level, full-frame shared kinetic captions', async () => {
    const {brief} = layeredExplainerAssetBrief({words, outputDurationSec: 90});
    const s0 = brief.slots[0]!;
    const answered = applyLabeledAssetBindings(brief, [{slotId: s0.id, status: 'uploaded', userAssetId: 'ub_slot_missing'}], new Map());
    const payload = {version: 1, styleId: 'subject_stage', matteUrl: 'm.webm', spans: [{start: 0, end: 90, stage: 'S4', design: {kind: 'restrained'}}]};
    const out = await composeLayeredExplainerStage({payload: payload as never, cutaways: [], brief: answered as never, assetById: new Map(), captionWords: words, durationSec: 90, fps: 30, width: 1080, height: 1920,
      speakerBox: {x: 0.1, y: 0.3, w: 0.8, h: 0.7}, director: null});
    expect(out.applied).toBe(true);
    expect(out.captions!.report.basicFallbackWords).toBe(0); // every word through the shared engine (chunked retry of the one full-frame window)
    expect(out.captions!.report.kineticWords).toBe(words.length);
    const p = out.payload as unknown as {spans: unknown; room?: unknown; kineticCaptions?: Array<{mode: string}>};
    expect(p.spans).toEqual(payload.spans);
    expect(p.room).toBeUndefined();
    expect(p.kineticCaptions?.length).toBeGreaterThan(0);
    expect(new Set(p.kineticCaptions!.map(k => k.mode))).toEqual(new Set(['full']));
    expect(out.placement.placements).toEqual([]);
    expect(out.placement.unused[0]!.reason).toMatch(/file unavailable/);
    expect(out.warnings[0]).toMatch(/^layered_explainer:captions_only:no_asset_placed/);
    expect(out.warnings.some(w => /^layered_explainer:captions:kinetic=[1-9]/.test(w))).toBe(true);
   }, 60_000);
});

describe('analyzeVideo wiring', () => {
  const src = readFileSync(new URL('../../pipeline/analyzeVideo.ts', import.meta.url), 'utf8');
  it('runs only for a layered brief on an owned stage (flag-gated), with no Director call, and mutes captions only under stage-owned windows', () => {
    expect(src).toMatch(/if \(subjectStagePayload && layeredAsks\) \{/); // 2026-12-08: also with no upload (captions-only)
    expect(src).toMatch(/const layeredAsks = polishPath && flags\.layeredExplainerAssets && pipelineOwns\(editingPipeline, 'subject_stage'\)/);
    expect(src).toMatch(/composeLayeredExplainerStage\(\{[\s\S]*?director: null/);
    expect(src).toMatch(/\.\.\.\(layeredMute \? \{captionMuteRanges: layeredMute\} : \{\}\)/);
    expect(src).toMatch(/\.\.\.\(layeredStage \? \{subjectStage: \{\.\.\.layeredStage/);
  });
});
