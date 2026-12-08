/**
 * P5: the analyze request carries the app's gallery B-roll (<= 12, App.tsx) plus every uploaded layered answer (<= 45 slots, layeredAssetRequests.ts): the schema must accept the
 * largest such request (it used to reject anything over 48 urls), and the paid-describe cap stays in describeUserBrollAssets (12 + 48 known = 60).
 */
import {describe, expect, it} from 'vitest';
import {analyzeRequestSchema} from './schemas.ts';
import {MAX_USER_ASSETS_KNOWN} from '../stages/broll/userBrollDescribe.ts';
import {layeredExplainerAssetBrief} from '../stages/subjectStage/layeredAssetRequests.ts';

const url = (i: number) => `https://example.test/asset-${i}.jpg`;
describe('layered intake request size', () => {
  it('the largest brief (a long video) asks <= 45 assets, so bindings (<= 48) always fit', () => {
    const words = Array.from({length: 1400}, (_, i) => ({text: ['revenue', 'dashboard', 'customers', 'shopify', 'chat', 'app', 'growth'][i % 7]!, start: i * 0.3, end: i * 0.3 + 0.25}));
    const {brief} = layeredExplainerAssetBrief({words, outputDurationSec: 420});
    expect(brief.slots.length).toBeLessThanOrEqual(45);
  });
  it('12 gallery clips + 45 answers (57 urls) and 45 bindings are accepted', () => {
    const r = analyzeRequestSchema.safeParse({videoUrl: url(0), languageCode: 'en', userBrollUrls: Array.from({length: 57}, (_, i) => url(i + 1)),
      labeledAssetBindings: Array.from({length: 45}, (_, i) => ({slotId: `lx_s1_context_photo_${i + 1}`, status: 'uploaded', assetUrl: url(i + 13)}))});
    expect(r.success, r.success ? '' : JSON.stringify(r.error.issues.slice(0, 2))).toBe(true);
  });
  it('the url cap equals what the server can use: 12 paid describes + MAX_USER_ASSETS_KNOWN', () => {
    expect(analyzeRequestSchema.safeParse({videoUrl: url(0), languageCode: 'en', userBrollUrls: Array.from({length: 12 + MAX_USER_ASSETS_KNOWN}, (_, i) => url(i + 1))}).success).toBe(true);
    expect(analyzeRequestSchema.safeParse({videoUrl: url(0), languageCode: 'en', userBrollUrls: Array.from({length: 13 + MAX_USER_ASSETS_KNOWN}, (_, i) => url(i + 1))}).success).toBe(false);
  });
});
