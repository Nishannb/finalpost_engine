/**
 * 2026-12-08 Layered Explainer migration: `kinetic_typography` (the unchanged app contract) -> the internal pipeline (lib/kineticRouting.ts), the
 * kinetic_typography_old fallbacks and their visibility. Same harness as fullEditLifecycle.test.ts: store, analysis, render, notifier, the source probe and
 * the remote-matte configuration are mocked; no network, no model call, no render, no GPU.
 */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const db = vi.hoisted(() => ({jobs: new Map<string, unknown>(), blueprints: new Map<string, unknown>(), analysis: new Map<string, unknown>()}));
const mocks = vi.hoisted(() => ({startAnalysis: vi.fn(), startRender: vi.fn(), loadRenderJob: vi.fn(), notify: vi.fn(), probe: vi.fn(), remote: {on: true}}));

vi.mock('../store/engineStore.ts', () => ({
  loadCaptionsEditJob: async (id: string) => structuredClone(db.jobs.get(id) ?? null),
  saveCaptionsEditJob: async (job: {editJobId: string}) => { db.jobs.set(job.editJobId, structuredClone(job)); },
  loadAnalysisJob: async (id: string) => structuredClone(db.analysis.get(id) ?? null),
  loadBlueprint: async (id: string) => structuredClone(db.blueprints.get(id) ?? null),
  saveBlueprint: async () => undefined,
  saveDurableBlueprint: async () => undefined,
  loadDurableBlueprint: async () => null,
}));
vi.mock('../lib/entitlement.ts', () => ({checkFullEditForWorker: async () => 'allow', checkPaidKineticForWorker: async () => 'allow'}));
vi.mock('../pipeline/analysisRunner.ts', () => ({startAnalysis: (...a: unknown[]) => mocks.startAnalysis(...a)}));
vi.mock('../pipeline/renderRunner.ts', () => ({startRender: (...a: unknown[]) => mocks.startRender(...a), loadRenderJob: (...a: unknown[]) => mocks.loadRenderJob(...a), refreshRenderJob: async (job: unknown) => job}));
vi.mock('../http/notifyCreator.ts', async importOriginal => ({...(await importOriginal<typeof import('../http/notifyCreator.ts')>()), notifyCreatorEditDone: (...a: unknown[]) => mocks.notify(...a)}));
vi.mock('../pipeline/captionKitBurn.ts', () => ({burnCaptionKitVideo: async () => undefined}));
vi.mock('../storage/r2.ts', () => ({presignSourceVideo: async () => ({key: 'k', publicUrl: 'https://cdn/src.mp4', uploadUrl: 'https://up'}), sourceObjectExists: async () => true}));
vi.mock('../media/ffmpeg.ts', async importOriginal => ({...(await importOriginal<typeof import('../media/ffmpeg.ts')>()), probeMedia: (...a: unknown[]) => mocks.probe(...a)}));
vi.mock('../media/remoteRvm.ts', async importOriginal => ({...(await importOriginal<typeof import('../media/remoteRvm.ts')>()), remoteRvmConfigured: () => mocks.remote.on}));

import {env} from '../config/env.ts';
import {createCaptionsEditJob, loadCaptionsEditJob, markCaptionsSourceUploaded, submitFullEditAssets} from '../pipeline/captionsEditRunner.ts';

const e = env as unknown as Record<string, unknown>;
const saved = {route: e.KINETIC_TYPOGRAPHY_ROUTE, ids: e.LAYERED_EXPLAINER_USER_IDS, max: e.LAYERED_EXPLAINER_MAX_SOURCE_SEC};
const LSLOT = {id: 'lx_s1_analytics_1', kind: 'screenshot', label: 'Analytics screenshot (1 of 1)', status: 'needed', required: false, reason: 'x', category: 'analytics', visualUse: 'split_screen'};
const KSLOT = {id: 'asset_broll_1', kind: 'broll_clip', label: 'Clip: office', status: 'needed', required: false, reason: 'x'};
const LAYERED_OK = ['polish_subject_stage:on', 'layered_explainer:captions_only:no_asset_placed,uploads:0', 'layered_explainer:captions:kinetic=40,basic_broll=0,stage=0,basic_fallback=0,regions=1'];

function bp(id: string, slots: unknown[], warnings: string[] = []) {
  return {blueprintId: id, outputDurationSec: 30, captionWords: [], captionDirection: {bottomFrac: 0.2}, assetBrief: {version: 1, outputDurationSec: 30, slots}, stats: {warnings}};
}
/** queue the analysis result the NEXT startAnalysis call will find */
const results: Array<{bp: ReturnType<typeof bp>; degradedReasons?: string[]}> = [];
const queue = (b: ReturnType<typeof bp>, degradedReasons: string[] = []) => results.push({bp: b, degradedReasons});

async function start(userId = 'u1') {
  const {job} = await createCaptionsEditJob({userId, contentType: 'video/mp4', languageCode: 'en' as never, captionTemplate: 'karaoke' as never, mode: 'full_edit',
    style: 'kinetic_typography', footageKind: 'camera' as never, fullEdit: {renderFlags: {brollEnabled: true, zoomEnabled: true, trimEnabled: true}}});
  await markCaptionsSourceUploaded(job.editJobId, userId);
  return job.editJobId;
}
async function settled(id: string, ...statuses: string[]) {
  await vi.waitFor(async () => expect(statuses).toContain((await loadCaptionsEditJob(id))!.status), {timeout: 4000, interval: 15});
  return (await loadCaptionsEditJob(id))!;
}
const calls = () => mocks.startAnalysis.mock.calls.map(c => c[0] as Record<string, unknown>);
const sent = () => mocks.notify.mock.calls.map(c => (c[0] as {type?: string}).type);

beforeEach(() => {
  db.jobs.clear(); db.blueprints.clear(); db.analysis.clear(); results.length = 0;
  vi.clearAllMocks();
  mocks.remote.on = true;
  mocks.probe.mockResolvedValue({durationSec: 35, width: 1080, height: 1920});
  mocks.startAnalysis.mockImplementation(async (input: {style?: string}) => {
    const id = `an_${mocks.startAnalysis.mock.calls.length}`;
    const r = results.shift();
    if (r) {
      db.blueprints.set(r.bp.blueprintId, r.bp);
      db.analysis.set(id, {analysisJobId: id, status: 'done', progress: 1, blueprint: r.bp, style: input.style, degraded: (r.degradedReasons ?? []).length > 0, degradedReasons: r.degradedReasons ?? [], styleNotes: []});
    }
    return {analysisJobId: id};
  });
  mocks.startRender.mockImplementation(async () => ({renderJobId: `r_${mocks.startRender.mock.calls.length}`}));
  mocks.loadRenderJob.mockImplementation(async (id: string) => ({renderJobId: id, status: 'done', progress: 1, outputUrl: 'https://cdn/out.mp4', outputDurationSec: 29}));
});
afterEach(() => { e.KINETIC_TYPOGRAPHY_ROUTE = saved.route; e.LAYERED_EXPLAINER_USER_IDS = saved.ids; e.LAYERED_EXPLAINER_MAX_SOURCE_SEC = saved.max; });

describe('routing (default = today, rollback = one setting)', () => {
  it('DEFAULT (no setting): kinetic_typography runs kinetic_typography_old exactly as before; the route is recorded', async () => {
    queue(bp('b1', []));
    const id = await start();
    const job = await settled(id, 'done');
    expect(calls()[0]).toMatchObject({style: 'kinetic_typography'});
    expect(calls()[0]!.layeredExplainer).toBeUndefined();
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(job.style).toBe('kinetic_typography');
    expect(job.pipelineRoute).toMatchObject({requestedStyle: 'kinetic_typography', resolvedPipeline: 'kinetic_typography_old', decidedBy: 'route:kinetic_typography_old'});
    expect(job.styleNotes).toEqual([]); // the default route leaves the style notes exactly as before
  });
  it('layered_explainer: the same app request runs Subject Stage + layered (external style unchanged); the gate shows the layered requests', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('b1', [LSLOT], LAYERED_OK));
    const id = await start();
    const job = await settled(id, 'awaiting_assets');
    expect(calls()[0]).toMatchObject({style: 'subject_stage', layeredExplainer: true});
    expect(job.style).toBe('kinetic_typography');
    expect(job.pipelineRoute?.resolvedPipeline).toBe('layered_explainer');
    expect(job.pipelineRoute?.fallback).toBeUndefined();
    expect(job.assetBrief?.slots[0]?.id).toBe('lx_s1_analytics_1');
    expect(job.styleNotes).toContain('pipeline:layered_explainer');
    expect(sent()).toEqual(['assets_needed']);
  });
  it('allowlist (canary): only the listed account gets Layered Explainer', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'allowlist'; e.LAYERED_EXPLAINER_USER_IDS = 'canary-user';
    queue(bp('b1', [], LAYERED_OK)); queue(bp('b2', []));
    const a = await start('canary-user'); await settled(a, 'done');
    const b = await start('someone-else'); await settled(b, 'done');
    expect(calls().map(c => c.style)).toEqual(['subject_stage', 'kinetic_typography']);
  });
  it('an unknown route value is kinetic_typography_old (fail safe)', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered';
    queue(bp('b1', []));
    const id = await start();
    expect((await settled(id, 'done')).pipelineRoute?.resolvedPipeline).toBe('kinetic_typography_old');
  });
});

describe('fallback to kinetic_typography_old (owner decision 1)', () => {
  it('1. source longer than the Layered limit: decided BEFORE any paid analysis (one analysis only, as old)', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    mocks.probe.mockResolvedValue({durationSec: 150, width: 1080, height: 1920});
    queue(bp('b1', []));
    const job = await settled(await start(), 'done');
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatchObject({style: 'kinetic_typography'});
    expect(job.pipelineRoute).toMatchObject({resolvedPipeline: 'kinetic_typography_old', fallback: {from: 'layered_explainer', reason: 'source_too_long', stage: 'pre_analysis'}});
    expect(job.styleNotes?.some(n => n.startsWith('pipeline_fallback:kinetic_typography_old:source_too_long'))).toBe(true);
  });
  it('the limit is never above the Subject Stage 120 s ceiling, whatever the setting says', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer'; e.LAYERED_EXPLAINER_MAX_SOURCE_SEC = 600;
    mocks.probe.mockResolvedValue({durationSec: 121, width: 1080, height: 1920});
    queue(bp('b1', []));
    expect((await settled(await start(), 'done')).pipelineRoute?.fallback?.reason).toBe('source_too_long');
  });
  it('no remote GPU matte worker configured on this (CPU) host: old before analysis', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer'; mocks.remote.on = false;
    queue(bp('b1', []));
    const job = await settled(await start(), 'done');
    expect(calls().map(c => c.style)).toEqual(['kinetic_typography']);
    expect(job.pipelineRoute?.fallback?.reason).toBe('no_remote_matte_backend');
  });
  it('an unreadable source (probe failed): old, never a guess', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer'; mocks.probe.mockRejectedValue(new Error('ffprobe exited 1'));
    queue(bp('b1', []));
    expect((await settled(await start(), 'done')).pipelineRoute?.fallback?.reason).toBe('source_probe_failed');
  });
  it('2. the Modal matte failed / timed out / failed its quality gate (Subject Stage skipped): re-analyzed ONCE as old, the reduced edit is never shipped', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL', [LSLOT], ['polish_subject_stage:skipped:matte_unavailable']), ['subject_stage_skipped:matte_unavailable']);
    queue(bp('bK', [KSLOT]));
    const job = await settled(await start(), 'awaiting_assets');
    expect(calls().map(c => c.style)).toEqual(['subject_stage', 'kinetic_typography']);
    expect(job.blueprintId).toBe('bK');
    expect(job.assetBrief?.slots[0]?.id).toBe('asset_broll_1'); // the OLD pipeline's own requests, not the layered ones
    expect(job.pipelineRoute).toMatchObject({resolvedPipeline: 'kinetic_typography_old', fallback: {reason: 'matte_unavailable', detail: 'matte_unavailable', stage: 'analysis'}});
    expect(job.styleNotes).toEqual(expect.arrayContaining(['pipeline:kinetic_typography_old', 'pipeline_fallback:kinetic_typography_old:matte_unavailable:matte_unavailable']));
    expect(sent()).toEqual(['assets_needed']);
  });
  it('3. the layered composition failed AFTER the creator uploaded: old with their files as its assets, no second asset gate, rendered once', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL1', [LSLOT], LAYERED_OK));
    const id = await start();
    await settled(id, 'awaiting_assets');
    queue(bp('bL2', [{...LSLOT, status: 'uploaded'}], ['polish_subject_stage:on', 'layered_explainer:failed:boom']));
    queue(bp('bK', [KSLOT]));
    const bindings = [{slotId: 'lx_s1_analytics_1', status: 'uploaded' as const, assetUrl: 'https://cdn/chart.png', kind: 'screenshot' as const}];
    await submitFullEditAssets({editJobId: id, userId: 'u1', bindings});
    const job = await settled(id, 'done');
    const [, second, third] = calls();
    expect(second).toMatchObject({style: 'subject_stage', layeredExplainer: true, labeledAssetBindings: bindings});
    expect(third).toMatchObject({style: 'kinetic_typography', userBrollUrls: ['https://cdn/chart.png'], useCache: false});
    expect(third!.labeledAssetBindings).toBeUndefined();
    expect(third!.priorAssetBrief).toBeUndefined();
    expect(job.pipelineRoute?.fallback).toMatchObject({reason: 'layered_composition_failed', stage: 'analysis'});
    expect(mocks.startRender).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['assets_needed', 'edit_done']);
  });
  it('3b. the Layered render failed: redone once as old (analysis + render) and delivered', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL', [], LAYERED_OK)); queue(bp('bK', []));
    mocks.loadRenderJob.mockImplementationOnce(async (rid: string) => ({renderJobId: rid, status: 'failed', progress: 0, errorCode: 'render_failed', errorMessage: 'Remotion render failed'}));
    const job = await settled(await start(), 'done');
    expect(calls().map(c => c.style)).toEqual(['subject_stage', 'kinetic_typography']);
    expect(mocks.startRender).toHaveBeenCalledTimes(2);
    expect(job.pipelineRoute?.fallback).toMatchObject({reason: 'render_failed', stage: 'render'});
    expect(sent()).toEqual(['edit_done']);
  });
  it('5. the old pipeline failing too fails the job clearly (no second fallback, no loop)', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL', [], LAYERED_OK)); queue(bp('bK', []));
    mocks.loadRenderJob.mockImplementation(async (rid: string) => ({renderJobId: rid, status: 'failed', progress: 0, errorCode: 'render_failed', errorMessage: 'Remotion render failed'}));
    const job = await settled(await start(), 'failed');
    expect(calls()).toHaveLength(2);
    expect(mocks.startRender).toHaveBeenCalledTimes(2);
    expect(job.pipelineRoute?.resolvedPipeline).toBe('kinetic_typography_old');
    expect(sent()).toEqual(['edit_failed']);
  });
  it('4. every request skipped is NOT a fallback: Layered Explainer renders from its plan (captions-only), no second analysis', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL', [LSLOT], LAYERED_OK));
    const id = await start();
    await settled(id, 'awaiting_assets');
    await submitFullEditAssets({editJobId: id, userId: 'u1', skipAll: true});
    const job = await settled(id, 'done');
    expect(calls()).toHaveLength(1);
    expect(job.pipelineRoute?.resolvedPipeline).toBe('layered_explainer');
    expect(job.pipelineRoute?.fallback).toBeUndefined();
  });
});

describe('fallback guarantees (2026-12-08 review)', () => {
  it('render failure AFTER the creator uploaded: the old pipeline gets their files, no second asset gate, one edit_done', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL1', [LSLOT], LAYERED_OK));
    const id = await start();
    await settled(id, 'awaiting_assets');
    queue(bp('bL2', [{...LSLOT, status: 'uploaded'}], LAYERED_OK));
    queue(bp('bK', [KSLOT])); // the old pipeline asks for its own B-roll: must NOT park the creator a second time
    mocks.loadRenderJob.mockImplementationOnce(async (rid: string) => ({renderJobId: rid, status: 'failed', progress: 0, errorCode: 'render_failed', errorMessage: 'Remotion render failed'}));
    const bindings = [{slotId: 'lx_s1_analytics_1', status: 'uploaded' as const, assetUrl: 'https://cdn/chart.png', kind: 'screenshot' as const}];
    await submitFullEditAssets({editJobId: id, userId: 'u1', bindings});
    const job = await settled(id, 'done');
    expect(calls().map(c => c.style)).toEqual(['subject_stage', 'subject_stage', 'kinetic_typography']);
    expect(calls()[2]).toMatchObject({userBrollUrls: ['https://cdn/chart.png'], useCache: false});
    expect(mocks.startRender).toHaveBeenCalledTimes(2);
    expect(job.pipelineRoute?.fallback).toMatchObject({reason: 'render_failed', stage: 'render'});
    expect(sent()).toEqual(['assets_needed', 'edit_done']);
  });
  it('no recursion: once on the old pipeline, a degraded / layered-looking analysis is NOT a second fallback (old ships its own outcome)', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL', [], ['polish_subject_stage:skipped:matte_unavailable']), ['subject_stage_skipped:matte_unavailable']);
    queue(bp('bK', [], ['layered_explainer:failed:x']), ['subject_stage_skipped:whatever']);
    const job = await settled(await start(), 'done');
    expect(calls()).toHaveLength(2);
    expect(mocks.startRender).toHaveBeenCalledTimes(1);
    expect(job.pipelineRoute?.fallback?.reason).toBe('matte_unavailable');
  });
  it('final failure after a fallback: the ORIGINAL reason stays recorded next to the final error; exactly one terminal notification', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    queue(bp('bL', [], ['polish_subject_stage:on', 'layered_explainer:failed:boom']));
    queue(bp('bK', []));
    mocks.loadRenderJob.mockImplementation(async (rid: string) => ({renderJobId: rid, status: 'failed', progress: 0, errorCode: 'render_failed', errorMessage: 'Remotion render failed'}));
    const job = await settled(await start(), 'failed');
    expect(job.pipelineRoute).toMatchObject({requestedStyle: 'kinetic_typography', resolvedPipeline: 'kinetic_typography_old', fallback: {reason: 'layered_composition_failed', stage: 'analysis'}});
    expect(job.errorCode).toBe('render_failed');
    expect(job.styleNotes?.some(n => n.startsWith('pipeline_fallback:kinetic_typography_old:layered_composition_failed'))).toBe(true);
    expect(sent()).toEqual(['edit_failed']);
    await new Promise(r => setTimeout(r, 80));
    expect(sent()).toEqual(['edit_failed']);
  });
  it('pure: a route falls back at most once; a non-layered route never does', async () => {
    const {fallBackRoute, initialPipelineRoute} = await import('../lib/kineticRouting.ts');
    const r = initialPipelineRoute({style: 'kinetic_typography', userId: 'u', mode: 'layered_explainer', allowedUserIds: '', now: 't'})!;
    const once = fallBackRoute(r, {reason: 'render_failed', stage: 'render', now: 't2'})!;
    expect(once.resolvedPipeline).toBe('kinetic_typography_old');
    expect(fallBackRoute(once, {reason: 'render_failed', stage: 'render', now: 't3'})).toBeNull();
    const old = initialPipelineRoute({style: 'kinetic_typography', userId: 'u', mode: undefined, allowedUserIds: '', now: 't'})!;
    expect(fallBackRoute(old, {reason: 'render_failed', stage: 'render', now: 't'})).toBeNull();
    expect(initialPipelineRoute({style: 'basic_captions' as never, userId: 'u', mode: 'layered_explainer', allowedUserIds: '', now: 't'})).toBeNull();
  });
});

describe('jobs created before this release keep their persisted pipeline', () => {
  it('an in-flight kinetic job without a route resumes as old even with the Layered route on', async () => {
    e.KINETIC_TYPOGRAPHY_ROUTE = 'layered_explainer';
    const old = {editJobId: 'ed_old', userId: 'u1', status: 'awaiting_assets', progress: 0.5, sourceKey: 'k', sourcePublicUrl: 'https://cdn/src.mp4', languageCode: 'en', captionTemplate: 'karaoke',
      mode: 'full_edit', style: 'kinetic_typography', footageKind: 'camera', blueprintId: 'bOld', assetBrief: {version: 1, outputDurationSec: 30, slots: [KSLOT]},
      fullEdit: {renderFlags: {brollEnabled: true, zoomEnabled: true, trimEnabled: true}}, createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z'};
    db.jobs.set('ed_old', old);
    db.blueprints.set('bOld', bp('bOld', [KSLOT]));
    queue(bp('bOld2', [{...KSLOT, status: 'uploaded'}]));
    await submitFullEditAssets({editJobId: 'ed_old', userId: 'u1', bindings: [{slotId: 'asset_broll_1', status: 'uploaded', assetUrl: 'https://cdn/office.mp4', kind: 'broll_clip'}]});
    const job = await settled('ed_old', 'done');
    expect(calls()[0]).toMatchObject({style: 'kinetic_typography'});
    expect(calls()[0]!.layeredExplainer).toBeUndefined();
    expect(job.pipelineRoute).toBeUndefined();
    expect(mocks.probe).not.toHaveBeenCalled();
  });
});
