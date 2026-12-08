/**
 * P5: Layered Explainer production ORCHESTRATION, offline. The REAL runner and pipeline (startAnalysis -> analyzeVideo) on an ffmpeg test clip:
 *   transcript (Groq) and every Gemini answer are CANNED (fetch stubbed; any other host is blocked and recorded); storage and the analysis budget are mocked;
 *   the Subject Stage's matting result is MOCKED (runSubjectStage returns a fixed, schema-valid stage: the real stage needs RVM / a keyable plate, and RVM must not run).
 * Everything after it is real: the layered asset brief, the creator's bindings, the known-asset intake (no describe call), placement, the shared-engine captions, the caption
 * mute, the blueprint handoff (validated with the renderer's own schema).
 *
 * This is NOT a real-job validation: no real transcript, Director, stage planner, matte, R2 or render is exercised.
 *   PARITY_TESTS=1 npx vitest run src/eval/layeredExplainerOrchestration.test.ts
 */
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';

const ENABLED = process.env.PARITY_TESTS === '1';
const state = vi.hoisted(() => ({labels: [] as string[], blocked: [] as string[], failCompose: false, stageCalls: 0}));

vi.mock('../storage/r2.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../storage/r2.ts')>()),
  uploadSourceVideo: async () => ({publicUrl: 'staticFile:source.mp4', key: 'synthetic'}),
  uploadRenderedVideo: async () => ({publicUrl: 'staticFile:rendered.mp4', key: 'synthetic'}),
}));
vi.mock('../stages/render/renderBudget.ts', () => ({assertAnalysisAllowed: async () => {}, recordAnalysis: async () => {}}));
vi.mock('../lib/geminiEditBudget.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../lib/geminiEditBudget.ts')>();
  return {...actual, reserveGeminiAttempt: (url: string, label: string, code: Parameters<typeof actual.reserveGeminiAttempt>[2]) => {
    if (actual.isGeminiUrl(url)) state.labels.push(label);
    return actual.reserveGeminiAttempt(url, label, code);
  }};
});
// the matting result (RVM) is the one mocked stage: a schema-valid active stage with ONE designed text card (8-11 s) the layered additions must never cover
vi.mock('../pipeline/subjectStageStage.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../pipeline/subjectStageStage.ts')>();
  return {...actual, runSubjectStage: async (input: {durationSec: number}) => {
    state.stageCalls += 1;
    const d = input.durationSec;
    return {active: true, matteSec: 0, warnings: ['polish_subject_stage:test_payload'], requestedCutaways: [],
      payload: {version: 1, styleId: 'subject_stage', matteUrl: 'staticFile:matte.webm', bg: {blurPx: 0, dimPct: 0}, accents: [],
        spans: [{start: 0, end: 8, stage: 'S4', motion: {kind: 'none'}, enter: 'hard_cut', design: {kind: 'restrained', reason: 'test'}},
          {start: 8, end: 11, stage: 'S4', motion: {kind: 'none'}, enter: 'hard_cut', design: {kind: 'restrained', reason: 'test-card'}},
          {start: 11, end: d, stage: 'S4', motion: {kind: 'none'}, enter: 'hard_cut', design: {kind: 'restrained', reason: 'test'}}]}};
  }};
});
// caption-planning failure injection (off unless a test turns it on); otherwise the real function
vi.mock('../stages/subjectStage/layeredExplainerStage.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../stages/subjectStage/layeredExplainerStage.ts')>();
  return {...actual, composeLayeredExplainerStage: (async (...a: Parameters<typeof actual.composeLayeredExplainerStage>) => {
    if (state.failCompose) throw new Error('injected caption planning failure');
    return actual.composeLayeredExplainerStage(...a);
  }) as typeof actual.composeLayeredExplainerStage};
});

import {env} from '../config/env.ts';
import type {AnalysisJob} from '../types/blueprint.ts';
import {script90sWords} from '../stages/subjectStage/fixtures/layeredExplainer90s.ts';

const DUR = 45;
const WORDS = script90sWords().filter(w => w.end < DUR - 1).map(w => ({word: w.text, start: w.start, end: w.end}));
const ALLOWED_HOSTS = ['generativelanguage.googleapis.com', 'api.groq.com'];
const gemini = (text: string) => new Response(JSON.stringify({candidates: [{content: {parts: [{text}]}}], usageMetadata: {promptTokenCount: 10, candidatesTokenCount: 5}}), {status: 200});
const DIRECTOR_REPLY = {topic: 't', hook_title: 'Spot the scam', hook_style: 'minimal', moments: [], caption: {}};
function reply(body: string, host: string): Response {
  if (host === 'api.groq.com') return new Response(JSON.stringify({text: WORDS.map(w => w.word).join(' '), language: 'en', duration: DUR, words: WORDS}), {status: 200});
  if (body.includes('Vertical talking-head video frame')) return gemini(JSON.stringify({x: 0.2, y: 0.25, w: 0.6, h: 0.75}));
  if (body.includes('planned overlay layout')) return gemini('{"notes":""}');
  if (body.includes('"beats"') || body.includes('"elements"')) return gemini('{}');
  if (/keep[ _-]?plan|keepRanges|keep_ranges/i.test(body)) return gemini('{}');
  return gemini(JSON.stringify(DIRECTOR_REPLY));
}

const PUBLIC = resolve(fileURLToPath(import.meta.url), '../../../../remotion/public');
// 2026-12-08: the layered screenshots are test fixtures, kept OUT of remotion/public (which ships to the Remotion site)
const LAYERED_FIXTURES = resolve(fileURLToPath(import.meta.url), '../../stages/subjectStage/fixtures/p1-layered');
const FILES = {analytics: [join(LAYERED_FIXTURES, 'analytics-retention.png'), join(LAYERED_FIXTURES, 'retention-card.png')], photo: [join(PUBLIC, 'wp36-fixtures/pixabay-2464465.jpg'), join(PUBLIC, 'wp36-fixtures/pexels-4968545.jpg'), join(PUBLIC, 'wp36-fixtures/pexels-6611936.jpg')]};

const e = env as unknown as Record<string, unknown>;
const SERVER: Record<string, unknown> = {
  GEMINI_API_KEY: 'test-gemini-offline', GROQ_API_KEY: 'test-groq-offline', ANTHROPIC_API_KEY: '', PEXELS_API_KEY: '', PIXABAY_API_KEY: '', KLIPY_API_KEY: '',
  CONTENT_PROFILE_ENABLED: false, OCCUPANCY_CONTEXT_V2: false, HOOK_TITLE_POLICY: 'placeholder', DIRECTOR_V2: false, NORTH_STAR: false, VISUAL_CONTEXT_V2: false,
  CLAUDE_EDIT_BUDGET_USD: 0, GEMINI_EDIT_MAX_REQUESTS: 0, POLISH_MUSIC_BED_URL: '', RVM_PYTHON: '', REDIS_URL: '',
  PRODUCT_EDIT_PROFILE: 'polish', EDIT_STYLES_ENGINE_FLAGS: true, SUBJECT_STAGE_PICKER: true, POLISH_SUBJECT_STAGE: true, POLISH_LAYERED_EXPLAINER_ASSETS: false,
};
const original: Record<string, unknown> = {};
const originalProcess: Record<string, string | undefined> = {};
let work: string;
let video: string;
let n = 0;

beforeAll(() => {
  if (!ENABLED) return;
  for (const key of Object.keys(SERVER)) original[key] = e[key];
  for (const key of ['TMPDIR', 'MUSIC_SPECIALIST', 'MUSIC_SPECIALIST_LIVE', 'RUNWARE_API_KEY', 'POLISH_MUSIC_BED_URL', 'RVM_PYTHON']) originalProcess[key] = process.env[key];
  Object.assign(process.env, {MUSIC_SPECIALIST: 'off', MUSIC_SPECIALIST_LIVE: '', RUNWARE_API_KEY: '', POLISH_MUSIC_BED_URL: '', RVM_PYTHON: ''});
  work = mkdtempSync(join(tmpdir(), 'layered-orch-'));
  process.env.TMPDIR = join(work, 'tmp');
  mkdirSync(process.env.TMPDIR);
  video = join(work, 'source.mp4');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=720x1280:rate=30:duration=${DUR}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${DUR}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
  vi.stubGlobal('fetch', async (url: string | URL, init?: {body?: unknown}) => {
    const parsed = new URL(String(url));
    if (!ALLOWED_HOSTS.includes(parsed.hostname)) { state.blocked.push(parsed.hostname); throw new Error(`blocked outbound request to ${parsed.hostname}`); }
    return reply(typeof init?.body === 'string' ? init.body : '', parsed.hostname);
  });
}, 120_000);

afterAll(() => {
  if (!ENABLED) return;
  vi.unstubAllGlobals();
  Object.assign(e, original);
  for (const [key, value] of Object.entries(originalProcess)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  rmSync(work, {recursive: true, force: true});
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Run = {job: AnalysisJob; bp: Json; warnings: string[]; labels: string[]; blocked: string[]};

async function run(flag: boolean, extra: Json = {}): Promise<Run> {
  Object.assign(e, original, SERVER, {POLISH_LAYERED_EXPLAINER_ASSETS: flag});
  const {startAnalysis} = await import('../pipeline/analysisRunner.ts');
  const {loadAnalysisJob} = await import('../store/engineStore.ts');
  state.labels = []; state.blocked = [];
  n += 1;
  const started = await startAnalysis({userId: `layered-${n}`, videoUrl: video, languageCode: 'en' as never, useCache: false, style: 'subject_stage', ...extra} as never);
  let job: AnalysisJob | null = started;
  await vi.waitFor(async () => { job = await loadAnalysisJob(started.analysisJobId); expect(['done', 'failed']).toContain(job?.status); }, {timeout: 300_000, interval: 100});
  const done = job as unknown as AnalysisJob;
  const bp = (done.blueprint ?? {}) as Json;
  return {job: done, bp, warnings: ((bp.stats as Json | undefined)?.warnings ?? []) as string[], labels: [...state.labels], blocked: [...state.blocked]};
}

const d = ENABLED ? describe : describe.skip;
d('Layered Explainer orchestration (offline, mocked providers)', () => {
  let off: Run, ask: Run, answered: Run, again: Run;
  let bindings: Json[];
  beforeAll(async () => {
    off = await run(false);
    ask = await run(true);
    const slots = (ask.bp.assetBrief?.slots ?? []) as Json[];
    const analytics = slots.filter(s => s.category === 'analytics');
    const photos = slots.filter(s => s.category === 'context_photo');
    bindings = [
      ...analytics.slice(0, 2).map((s, i) => ({slotId: s.id, status: 'uploaded', assetUrl: FILES.analytics[i]!, userAssetId: `ub_slot_${s.id}`, kind: s.kind, label: s.label})),
      ...photos.slice(0, 3).map((s, i) => ({slotId: s.id, status: 'uploaded', assetUrl: FILES.photo[i]!, userAssetId: `ub_slot_${s.id}`, kind: s.kind, label: s.label})),
      ...slots.filter(s => !analytics.slice(0, 2).includes(s) && !photos.slice(0, 3).includes(s)).map(s => ({slotId: s.id, status: 'skipped', kind: s.kind, label: s.label})),
    ];
    answered = await run(true, {labeledAssetBindings: bindings, priorAssetBrief: ask.bp.assetBrief});
    again = await run(true, {labeledAssetBindings: bindings, priorAssetBrief: ask.bp.assetBrief});
  }, 900_000);

  it('every run finished; no host other than the canned Groq / Gemini stubs was contacted; the mocked stage ran', () => {
    for (const r of [off, ask, answered, again]) { expect(r.job.status, r.job.error?.message).toBe('done'); expect(r.blocked).toEqual([]); }
    expect(state.stageCalls).toBeGreaterThanOrEqual(4);
  });
  it('1. flag OFF: no layered brief, no layered fields; the stage mutes captions for its whole run, as before', () => {
    expect(off.warnings.some(w => w.startsWith('asset_brief:layered_explainer'))).toBe(false);
    expect((off.bp.assetBrief?.slots ?? []).some((s: Json) => String(s.id).startsWith('lx_'))).toBe(false);
    expect(off.bp.subjectStage.kineticCaptions).toBeUndefined();
    expect(off.bp.subjectStage.room).toBeUndefined();
    expect(off.warnings.some(w => w.startsWith('layered_explainer:'))).toBe(false);
  });
  it('flag ON, first pass: the layered requests are asked (no uploads yet: the stage spans are unchanged; captions already from the shared engine, full-frame)', () => {
    expect(ask.warnings.some(w => w.startsWith('asset_brief:layered_explainer'))).toBe(true);
    const slots = ask.bp.assetBrief.slots as Json[];
    expect(slots.length).toBeGreaterThanOrEqual(8);
    expect(slots.every(s => String(s.id).startsWith('lx_') && s.ask && s.visualUse)).toBe(true);
    expect(new Set((ask.bp.subjectStage.kineticCaptions as Json[]).map(k => k.mode))).toEqual(new Set(['full'])); // shared-engine captions, full-frame (owner decision 4)
    expect(ask.bp.subjectStage.spans).toEqual(off.bp.subjectStage.spans);
  });
  it('2. flag ON with answers: uploads described by their request (NO describe call), placed by purpose, shared-engine captions attached, valid for the renderer', async () => {
    expect(answered.warnings).toContain(`user_assets:described_by_request:${bindings.filter(b => b.status === 'uploaded').length}`);
    expect(answered.labels.filter(l => l === 'Gemini user asset describe')).toEqual([]);
    const placed = answered.warnings.find(w => w.startsWith('layered_explainer:placed:'))!;
    expect(placed).toBeTruthy();
    expect(Number(/placed:(\d+)/.exec(placed)![1])).toBeGreaterThan(0);
    const st = answered.bp.subjectStage as Json;
    expect(st.kineticCaptions.length).toBeGreaterThan(0);
    expect(st.room).toBeTruthy();
    // never over the stage's own designed card (8-11 s): the mocked payload marks it restrained, so it is not owned; the placements respect the mocked cutaways / spans
    const layeredSpans = (st.spans as Json[]).filter(s => s.design?.kind === 'layered');
    for (const s of layeredSpans) for (const el of s.design.elements) expect(String(el.props.imageSrc)).toMatch(/analytics-retention|retention-card|pixabay|pexels/);
    // captions: muted only under the stage's own text (none here) instead of the whole stage run
    expect(answered.bp.captionMuteRanges ?? []).toEqual([]);
    // the renderer's schema accepts the handoff
    const {timelineBlueprintSchema} = await import('../../../remotion/src/blueprintSchema.ts');
    const parsed = timelineBlueprintSchema.safeParse(answered.bp);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 3))).toBe(true);
  });
  it('8. repeated analysis with the same answers: identical placements and caption regions (no duplicate or drifting assignment)', () => {
    const shape = (r: Run) => ({spans: r.bp.subjectStage.spans, cutaways: r.bp.subjectStage.cutaways ?? [], frames: r.bp.subjectStage.speakerFrames ?? [],
      regions: (r.bp.subjectStage.kineticCaptions as Json[]).map(k => ({id: k.id, region: k.region, windows: k.windows, events: k.spec.events.length}))});
    expect(shape(again)).toEqual(shape(answered));
    const srcs = (answered.bp.subjectStage.spans as Json[]).flatMap(s => s.design?.elements ?? []).map((el: Json) => el.props.imageSrc);
    expect(new Set(srcs).size).toBe(srcs.length);
  });
  it('3. missing assets (every request skipped): NOT a fallback: no placements, the stage spans as built, captions from the shared engine (full-frame)', async () => {
    const r = await run(true, {labeledAssetBindings: (ask.bp.assetBrief.slots as Json[]).map(s => ({slotId: s.id, status: 'skipped', kind: s.kind, label: s.label})), priorAssetBrief: ask.bp.assetBrief});
    expect(r.job.status).toBe('done');
    expect(new Set((r.bp.subjectStage.kineticCaptions as Json[]).map(k => k.mode))).toEqual(new Set(['full'])); // shared-engine captions, full-frame (owner decision 4)
    expect(r.warnings.some(w => w.startsWith('layered_explainer:captions_only:'))).toBe(true);
    expect(r.bp.subjectStage.spans).toEqual(off.bp.subjectStage.spans);
  }, 300_000);
  it('5. unavailable files (the uploads do not exist): dropped at intake and reported, nothing placed, captions still from the shared engine', async () => {
    const gone = bindings.map(b => (b.status === 'uploaded' ? {...b, assetUrl: join(work, `missing-${b.slotId}.png`)} : b));
    const r = await run(true, {labeledAssetBindings: gone, priorAssetBrief: ask.bp.assetBrief});
    expect(r.job.status).toBe('done');
    expect(r.warnings.some(w => w.startsWith('layered_explainer:captions_only:'))).toBe(true);
    expect(r.warnings.some(w => /^layered_explainer:unused:.*file unavailable/.test(w))).toBe(true);
    expect(new Set((r.bp.subjectStage.kineticCaptions as Json[]).map(k => k.mode))).toEqual(new Set(['full'])); // shared-engine captions, full-frame (owner decision 4)
    expect(r.bp.subjectStage.spans).toEqual(off.bp.subjectStage.spans);
  }, 300_000);
  it('4. invalid / incomplete planner output (a malformed prior brief, bindings for unknown slots): no crash, no invented placement', async () => {
    const junk = {version: 1, outputDurationSec: DUR, slots: [{id: 'lx_bogus', label: '', kind: 'screenshot', status: 'needed'}]};
    const r = await run(true, {labeledAssetBindings: [{slotId: 'lx_bogus', status: 'uploaded', assetUrl: FILES.photo[0]}, {slotId: 'not_a_slot', status: 'uploaded', assetUrl: FILES.photo[1]}], priorAssetBrief: junk});
    expect(r.job.status).toBe('done');
    const placedSrc = ((r.bp.subjectStage.spans ?? []) as Json[]).flatMap(s => s.design?.elements ?? []).length;
    expect(placedSrc).toBe(0);
  }, 300_000);
  it('6. caption-planning failure: warned, and the stage ships exactly as the flag-off path builds it (no partial layered fields)', async () => {
    state.failCompose = true;
    try {
      const r = await run(true, {labeledAssetBindings: bindings, priorAssetBrief: ask.bp.assetBrief});
      expect(r.job.status).toBe('done');
      expect(r.warnings.some(w => w.startsWith('layered_explainer:failed:'))).toBe(true);
      expect(r.bp.subjectStage.kineticCaptions).toBeUndefined();
      expect(r.bp.subjectStage.spans).toEqual(off.bp.subjectStage.spans);
      expect(r.bp.captionMuteRanges).toEqual(off.bp.captionMuteRanges);
    } finally { state.failCompose = false; }
  }, 300_000);
});
