/**
 * P5 audit of the asset -> composition mapping (layeredAssetPlacement.ts) on representative offline fixtures. No model, no network: assets are described by their requests.
 */
import {describe, expect, it} from 'vitest';
import {ELIGIBLE, planLayeredPlacement, placementAssetsFromBrief, unresolvedUploads, type PlacementAsset} from './layeredAssetPlacement.ts';
import {script90sWords} from './fixtures/layeredExplainer90s.ts';

const words = script90sWords();
const asset = (o: Partial<PlacementAsset> & Pick<PlacementAsset, 'slotId' | 'category' | 'startSec' | 'endSec'>): PlacementAsset =>
  ({groupId: o.slotId, visualUse: 'behind_speaker', label: o.category, url: `staticFile:${o.slotId}.jpg`, mediaKind: 'image', width: 1200, height: 900, essential: false, evidence: false, ...o});

describe('the P5 table: each asset type gets only an eligible treatment', () => {
  // [asset type, category, visual use asked for, media, expected eligible uses]
  const table: Array<[string, string, string, 'image' | 'video', string[]]> = [
    ['app screenshot', 'app_interface', 'device_frame', 'image', ['split_screen', 'behind_speaker']],
    ['analytics screenshot', 'analytics', 'split_screen', 'image', ['split_screen', 'behind_speaker']],
    ['chat screenshot', 'chat', 'chat_panel', 'image', ['behind_speaker', 'split_screen']],
    ['logo', 'logo', 'logo_card', 'image', ['behind_speaker']],
    ['product photograph', 'product_photo', 'full_frame_broll', 'image', ['full_frame_broll', 'behind_speaker']],
    ['relevant photograph', 'context_photo', 'full_frame_broll', 'image', ['full_frame_broll', 'behind_speaker']],
    ['video', 'context_photo', 'full_frame_broll', 'video', ['full_frame_broll']],
  ];
  for (const [name, category, visualUse, mediaKind, eligible] of table) {
    it(`${name} -> ${eligible.join(' / ')}`, () => {
      const plan = planLayeredPlacement({durationSec: 90, words, assets: [asset({slotId: 'x', category, visualUse, mediaKind, startSec: 26, endSec: 38})]});
      expect(plan.placements).toHaveLength(1);
      expect(eligible).toContain(plan.placements[0]!.use);
      if (mediaKind === 'image') expect(plan.placements[0]!.use).toBe(eligible[0]);
    });
  }
  it('a video is never put in a panel: a category without full-frame B-roll leaves it unused, with the reason', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [asset({slotId: 'v', category: 'chat', mediaKind: 'video', startSec: 26, endSec: 38})]});
    expect(plan.placements).toEqual([]);
    expect(plan.unused[0]!.reason).toMatch(/media kind/);
  });
  it('the eligibility table covers every category the request planner asks for', () => {
    for (const c of ['analytics', 'chat', 'app_interface', 'website', 'transaction', 'product_photo', 'before_after', 'logo', 'person_photo', 'document', 'claim_evidence', 'context_photo']) expect(ELIGIBLE[c]?.length).toBeGreaterThan(0);
  });
});

describe('relevance and restraint', () => {
  const assets = [
    asset({slotId: 'qr', category: 'transaction', label: 'Payment screenshot: qr', visualUse: 'split_screen', startSec: 26, endSec: 38, evidence: true}),
    asset({slotId: 'reviews', category: 'website', label: 'Review page: reviews', startSec: 52, endSec: 60}),
    asset({slotId: 'shop', category: 'context_photo', label: 'Photo: instagram', visualUse: 'full_frame_broll', startSec: 0, endSec: 9}),
  ];
  const plan = planLayeredPlacement({durationSec: 90, words, assets});
  it('every placement sits inside the section its request was made for, at (or just before) the word it names', () => {
    for (const p of plan.placements) {
      const a = assets.find(x => x.slotId === p.slotId)!;
      expect(p.start).toBeGreaterThanOrEqual(a.startSec - 1);
      expect(p.start).toBeLessThan(a.endSec);
      if (p.anchorWord) {
        const w = words.find(x => x.text.toLowerCase().replace(/[^a-z0-9]/g, '').startsWith(p.anchorWord!.toLowerCase().replace(/[^a-z0-9]/g, '')) && x.start >= a.startSec - 1 && x.start < a.endSec)!;
        expect(w).toBeTruthy();
        expect(Math.abs(p.start - w.start)).toBeLessThanOrEqual(4.5);
      }
    }
  });
  it('nothing is placed for activity: no uploads = no compositions; assets hold no longer than their maximum; a section cannot be filled twice', () => {
    expect(planLayeredPlacement({durationSec: 90, words, assets: []}).placements).toEqual([]);
    const busy = planLayeredPlacement({durationSec: 90, words, assets: Array.from({length: 8}, (_, i) => asset({slotId: `p${i}`, category: 'website', startSec: 30, endSec: 34}))});
    expect(busy.placements.length).toBeLessThanOrEqual(1);
    expect(busy.unused.length).toBeGreaterThanOrEqual(7);
    for (const p of plan.placements) expect(p.end - p.start).toBeLessThanOrEqual(4.6);
  });
  it('no fabrication: every composition shows an uploaded file as-is (photo_ken_burns of its own url), never a generated chat / chart / logo', () => {
    for (const s of plan.spans) for (const el of s.design.elements) {
      expect(el.template).toBe('photo_ken_burns');
      expect(assets.map(a => a.url)).toContain(el.props.imageSrc);
    }
    for (const c of plan.cutaways) expect(assets.map(a => a.url)).toContain(c.assetUrl);
  });
});

describe('edge cases: missing metadata, duplicates, unknown, unavailable', () => {
  it('missing size: placed with a safe default aspect (no crash)', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [{...asset({slotId: 'n', category: 'analytics', visualUse: 'split_screen', startSec: 26, endSec: 38}), width: undefined, height: undefined}]});
    expect(plan.placements.map(p => p.use)).toEqual(['split_screen']);
  });
  it('the same file uploaded for two requests is shown once; the second is reported as a duplicate', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [
      asset({slotId: 'a', category: 'context_photo', visualUse: 'full_frame_broll', startSec: 40, endSec: 50, url: 'staticFile:same.jpg'}),
      asset({slotId: 'b', category: 'context_photo', visualUse: 'full_frame_broll', startSec: 52, endSec: 60, url: 'staticFile:same.jpg'})]});
    expect(plan.placements.map(p => p.slotId)).toEqual(['a']);
    expect(plan.unused).toEqual([{slotId: 'b', reason: 'duplicate upload: the same file already answers a'}]);
  });
  it('an unknown category is refused (never guessed into a composition)', () => {
    const plan = planLayeredPlacement({durationSec: 90, words, assets: [asset({slotId: 'u', category: 'mystery', startSec: 26, endSec: 38})]});
    expect(plan.placements).toEqual([]);
    expect(plan.unused[0]!.reason).toMatch(/unknown asset category/);
  });
  it('an upload that never reached the engine, or a slot without a category, is reported with its reason (not silently dropped)', () => {
    const brief = {slots: [
      {id: 'gone', label: 'x', status: 'uploaded', userAssetId: 'ub_slot_gone', startSec: 1, endSec: 5, category: 'analytics'},
      {id: 'nocat', label: 'y', status: 'uploaded', userAssetId: 'ub_1', startSec: 1, endSec: 5},
      {id: 'ok', label: 'z', status: 'uploaded', userAssetId: 'ub_2', startSec: 1, endSec: 5, category: 'logo'},
      {id: 'skip', label: 'w', status: 'skipped', startSec: 1, endSec: 5, category: 'logo'},
    ]};
    const byId = new Map([['ub_1', {url: 'u1', mediaKind: 'image' as const}], ['ub_2', {url: 'u2', mediaKind: 'image' as const}]]);
    expect(placementAssetsFromBrief(brief, byId).map(a => a.slotId)).toEqual(['ok']);
    expect(unresolvedUploads(brief, byId)).toEqual([
      {slotId: 'gone', reason: expect.stringMatching(/file unavailable/)},
      {slotId: 'nocat', reason: expect.stringMatching(/no asset category/)},
    ]);
  });
});
