/**
 * 2026-12-08 (P4): high-volume layered intake without a paid call per asset. Assets that answer a layered request are described by the request (no model call); every other asset
 * keeps the paid describe and its cap of 12. The model call (lib/http requestJson) is mocked: no network, nothing paid; it only counts.
 */
import {readdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';

const calls: string[] = [];
vi.mock('../../lib/http.ts', async orig => ({...(await orig<object>()), requestJson: vi.fn(async (url: string) => { calls.push(url); throw new Error('test: model call refused'); })}));
const {describeUserBrollAssets, MAX_USER_ASSETS_KNOWN} = await import('./userBrollDescribe.ts');
const {createWorkspace} = await import('../../lib/tempFiles.ts');
const {knownLayeredUploads, layeredExplainerAssetBrief} = await import('../subjectStage/layeredAssetRequests.ts');
const {script90sWords} = await import('../subjectStage/fixtures/layeredExplainer90s.ts');

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../remotion/public/wp36-fixtures');
const files = readdirSync(DIR).filter(f => f.endsWith('.jpg')).sort().map(f => path.join(DIR, f));
let ws: Awaited<ReturnType<typeof createWorkspace>>;
beforeAll(async () => { ws = await createWorkspace('p4-known'); });
afterAll(async () => { await ws.cleanup?.(); });

describe('describeUserBrollAssets with brief-known uploads', () => {
  it('fixtures: enough local stills to exceed the old cap', () => { expect(files.length).toBeGreaterThanOrEqual(17); });
  it('14 brief-answering uploads + 3 others: all 17 kept, the 14 with NO model call, only the 3 others go to the (capped) model path', async () => {
    calls.length = 0;
    const known = new Map(files.slice(0, 14).map((f, i) => [f, {description: `Analytics screenshot ${i + 1}. Upload the retention chart for 0:13-0:23.`}]));
    const out = await describeUserBrollAssets(files.slice(0, 17), ws, {known});
    expect(out).toHaveLength(17);
    for (const a of out.slice(0, 14)) { expect(a.description).toMatch(/^Analytics screenshot \d+\./); expect(a.width).toBeGreaterThan(0); }
    expect(out.map(a => a.id)).toEqual(Array.from({length: 17}, (_, i) => `ub_${i + 1}`));
    expect(calls.length).toBeLessThanOrEqual(3); // 3 if a Gemini key is configured, 0 otherwise; never one per known asset
  }, 120_000);
  it('without `known`: exactly as before (12 kept, the model path for each)', async () => {
    calls.length = 0;
    const out = await describeUserBrollAssets(files.slice(0, 17), ws);
    expect(out).toHaveLength(12);
    expect(calls.length).toBeLessThanOrEqual(12);
  }, 120_000);
  it('the known path is capped too (MAX_USER_ASSETS_KNOWN)', () => { expect(MAX_USER_ASSETS_KNOWN).toBe(48); });
});

describe('knownLayeredUploads: only uploads that answer a layered request', () => {
  const {brief} = layeredExplainerAssetBrief({words: script90sWords(), outputDurationSec: 90});
  const [a, b] = brief.slots;
  it('per-slot and per-group bindings; skipped and non-layered slots ignored; described by what the slot asked', () => {
    const group = brief.slots.find(s => (s.quantity ?? 1) > 1)!;
    const m = knownLayeredUploads([
      {slotId: a!.id, status: 'uploaded', assetUrl: 'https://cdn/x1.png'},
      {slotId: b!.id, status: 'skipped'},
      {slotId: 'asset_broll_1', status: 'uploaded', assetUrl: 'https://cdn/other.png'},
      {groupId: group.groupId!, status: 'uploaded', assetUrls: ['https://cdn/g1.png', 'https://cdn/g2.png']},
    ], brief);
    expect([...m.keys()].sort()).toEqual(['https://cdn/g1.png', 'https://cdn/g2.png', 'https://cdn/x1.png']);
    expect(m.get('https://cdn/x1.png')!.description).toContain(a!.label);
  });
});
