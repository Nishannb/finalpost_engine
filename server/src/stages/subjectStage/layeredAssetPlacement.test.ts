/**
 * Layered explainer asset placement (2026-12-08 P4): uploads placed by purpose and narration, never invented, never to fill time.
 */
import {describe, expect, it} from 'vitest';
import {anchorWord, ELIGIBLE, placementAssetsFromBrief, planLayeredPlacement, RULES, type PlacementAsset} from './layeredAssetPlacement.ts';
import {layeredExplainerAssetBrief} from './layeredAssetRequests.ts';
import {applyLabeledAssetBindings} from '../broll/labeledAssetBrief.ts';
import {script90sWords} from './fixtures/layeredExplainer90s.ts';

const words = script90sWords();
const asset = (o: Partial<PlacementAsset> & Pick<PlacementAsset, 'slotId' | 'category' | 'startSec' | 'endSec'>): PlacementAsset =>
  ({groupId: o.slotId, visualUse: 'behind_speaker', label: o.category, url: `staticFile:${o.slotId}.jpg`, mediaKind: 'image', width: 1200, height: 900, essential: false, evidence: false, ...o});
const useOf = (plan: ReturnType<typeof planLayeredPlacement>, id: string) => plan.placements.find(p => p.slotId === id)?.use;

describe('each asset goes where its purpose allows', () => {
  const plan = planLayeredPlacement({durationSec: 90, words, assets: [
    asset({slotId: 'analytics', category: 'analytics', visualUse: 'split_screen', startSec: 3, endSec: 9, essential: true, evidence: true}),
    asset({slotId: 'chat', category: 'chat', visualUse: 'chat_panel', startSec: 9, endSec: 14, evidence: true}),
    asset({slotId: 'app', category: 'app_interface', visualUse: 'device_frame', startSec: 26, endSec: 38}),
    asset({slotId: 'photo', category: 'context_photo', visualUse: 'full_frame_broll', startSec: 52, endSec: 58}),
    asset({slotId: 'product', category: 'product_photo', visualUse: 'full_frame_broll', startSec: 40, endSec: 46}),
    asset({slotId: 'logo', category: 'logo', visualUse: 'logo_card', startSec: 60, endSec: 66, width: 600, height: 600}),
    asset({slotId: 'clip', category: 'analytics', visualUse: 'split_screen', startSec: 70, endSec: 76, mediaKind: 'video'}),
  ]});
  it('analytics -> split screen; chat -> a panel behind the speaker; app -> split; photos / products -> full-frame B-roll; logo -> behind', () => {
    expect(useOf(plan, 'analytics')).toBe('split_screen');
    expect(useOf(plan, 'chat')).toBe('behind_speaker');
    expect(useOf(plan, 'app')).toBe('split_screen');
    expect(useOf(plan, 'photo')).toBe('full_frame_broll');
    expect(useOf(plan, 'product')).toBe('full_frame_broll');
    expect(useOf(plan, 'logo')).toBe('behind_speaker');
  });
  it('a video can only be full-frame B-roll; an analytics clip has no such use, so it is reported unused (never forced in)', () => {
    expect(useOf(plan, 'clip')).toBeUndefined();
    expect(plan.unused.find(u => u.slotId === 'clip')?.reason).toMatch(/media kind/);
  });
  it('every placement is a valid use for its category', () => {
    const cat = Object.fromEntries(['analytics:analytics', 'chat:chat', 'app:app_interface', 'photo:context_photo', 'product:product_photo', 'logo:logo'].map(x => x.split(':')));
    for (const p of plan.placements) expect(ELIGIBLE[cat[p.slotId]!]).toContain(p.use);
  });
  it('a split screen moves the speaker into the lower window for its whole span (speaker frame), the evidence in the band above', () => {
    expect(plan.speakerFrames.length).toBeGreaterThan(0);
    const el = plan.elements.find(e => e.id === 'analytics')!;
    const f = plan.speakerFrames.find(x => x.start <= el.start && x.end >= el.end)!;
    expect(f.box.y).toBeGreaterThan(0.4);
    expect((el.rect.y + el.rect.h) * 1920).toBeLessThanOrEqual(f.box.y * 1920);
  });
});

describe('honesty: only uploaded files, never re-drawn evidence', () => {
  const plan = planLayeredPlacement({durationSec: 90, words, assets: [asset({slotId: 'chat', category: 'chat', visualUse: 'chat_panel', startSec: 9, endSec: 14, evidence: true})]});
  it('the chat screenshot is shown as the image itself (no generated chat bubbles)', () => {
    expect(plan.elements.every(e => e.template === 'photo_ken_burns' && e.props.imageSrc === 'staticFile:chat.jpg')).toBe(true);
    expect(plan.elements.some(e => (e.template as string) === 'chat_bubbles')).toBe(false);
  });
  it('screenshots stay whole: no accent bar, the crop is the whole image, only a 5 % push-in', () => {
    const e = plan.elements[0]!;
    expect(e.props.accentBar).toBe(false); expect(e.crop).toEqual({x: 0, y: 0, w: e.design.w, h: e.design.h}); expect(e.props.zoomTo).toBe(1.05);
  });
  it('skipped / still-needed slots place nothing', () => {
    const {brief} = layeredExplainerAssetBrief({words, outputDurationSec: 90});
    const [a, b, c] = brief.slots;
    const answered = applyLabeledAssetBindings(brief, [{slotId: a!.id, status: 'uploaded', userAssetId: 'ub_1'}, {slotId: b!.id, status: 'skipped'}], new Map());
    const assets = placementAssetsFromBrief(answered, new Map([['ub_1', {url: 'staticFile:x.png', mediaKind: 'image' as const, width: 1000, height: 800}]]));
    expect(assets.map(x => x.slotId)).toEqual([a!.id]);
    expect(assets.some(x => x.slotId === c!.id)).toBe(false);
  });
});

describe('timing comes from the narration', () => {
  it('anchored on the word the request names', () => {
    const a = asset({slotId: 'qr', category: 'transaction', label: 'Payment screenshot: qr (0:26–0:38)', startSec: 26, endSec: 38});
    const w = anchorWord(a, words)!;
    expect(w.text.toLowerCase()).toMatch(/^qr/);
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [a]});
    expect(plan.placements[0]!.start).toBeGreaterThanOrEqual(w.start - 0.6);
    expect(plan.placements[0]!.start).toBeLessThanOrEqual(w.start);
  });
  it('compositions never overlap and keep the gap; nothing in the opening second; B-roll stays under its share', () => {
    const many = Array.from({length: 14}, (_, i) => asset({slotId: `p${i}`, category: i % 2 ? 'context_photo' : 'analytics', visualUse: i % 2 ? 'full_frame_broll' : 'split_screen', startSec: i * 6, endSec: i * 6 + 6}));
    const plan = planLayeredPlacement({durationSec: 90, words, assets: many});
    const iv = plan.placements.map(p => ({s: p.use === 'split_screen' ? p.start - RULES.splitLeadSec : p.start, e: p.end})).sort((x, y) => x.s - y.s);
    for (let i = 1; i < iv.length; i++) expect(iv[i]!.s).toBeGreaterThanOrEqual(iv[i - 1]!.e + RULES.gapSec - 1e-6);
    expect(Math.min(...plan.placements.map(p => p.start))).toBeGreaterThanOrEqual(RULES.openingSec);
    expect(plan.cutaways.reduce((s, c) => s + c.end - c.start, 0)).toBeLessThanOrEqual(RULES.maxCutawayShare * 90 + 1e-6);
  });
  it('a group\'s B-roll siblings play back to back (consecutive full-frame segments, no talking-head blink)', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [1, 2].map(n => asset({slotId: `g_${n}`, groupId: 'g', category: 'context_photo', visualUse: 'full_frame_broll', startSec: 40, endSec: 50}))});
    expect(plan.cutaways).toHaveLength(2);
    expect(plan.cutaways[1]!.start).toBeCloseTo(plan.cutaways[0]!.end, 6);
  });
  it('no free time in its section = unused, with the reason (not placed to fill time)', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [
      asset({slotId: 'a', category: 'analytics', visualUse: 'split_screen', startSec: 30, endSec: 33, essential: true}),
      asset({slotId: 'b', category: 'website', startSec: 30, endSec: 33}),
    ]});
    expect(plan.placements.map(p => p.slotId)).toEqual(['a']);
    expect(plan.unused[0]).toMatchObject({slotId: 'b', reason: expect.stringMatching(/no free time/)});
  });
  it('two pieces of evidence in one split window: the band is never empty between them', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [1, 2].map(n => asset({slotId: `a_${n}`, groupId: 'a', category: 'analytics', visualUse: 'split_screen', startSec: 26, endSec: 38, essential: true, evidence: true}))});
    const els = plan.elements.sort((p, q) => p.start - q.start);
    expect(els).toHaveLength(2);
    expect(plan.speakerFrames).toHaveLength(1);
    expect(els[0]!.end).toBeCloseTo(els[1]!.start, 6);
  });
  it('a tall screenshot (a phone capture) prefers the split screen, where it can be large', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [asset({slotId: 'tall', category: 'chat', visualUse: 'chat_panel', startSec: 9, endSec: 14, width: 1170, height: 2532})]});
    expect(useOf(plan, 'tall')).toBe('split_screen');
  });
});
