/**
 * Async job wrapper around stages A→D.
 *
 * Analysis takes tens of seconds, which is far too long to hold a mobile HTTP
 * request open, so callers get a job id immediately and poll. Concurrency is
 * capped because ffmpeg is the one CPU-bound step and the API shares a small VPS.
 */

import {footageFingerprintKey, type FootageKind} from '../lib/footageKind.ts';
import {randomUUID} from 'node:crypto';

import {env} from '../config/env.ts';
import {polishRequestedEdits} from '../lib/editToolkits.ts';
import {EngineError, isEngineError, toEngineError} from '../lib/errors.ts';
import {createGeminiEditBudget, geminiBudgetFromLimit, geminiBudgetPlanFor, withGeminiBudget, withNoGemini, type GeminiEditBudget} from '../lib/geminiEditBudget.ts';
import {analyzeOverridesFor, graphicsFingerprintKey, normalizeEditProfile, profileFingerprintKey, unrecognizedEditProfile, requestGraphicsStatus, type ProductEditProfile} from '../lib/productEditProfile.ts';
import {stageLogger} from '../lib/logger.ts';
import {normalizeProvidedCutoutUrl} from '../lib/providedCutout.ts';
import {
  fingerprintSource,
  grantBlueprintAccess,
  loadBlueprintByFingerprint,
  loadBlueprintGraphicsStatus,
  loadBlueprintStyleReasons,
  saveAnalysisJob,
  saveBlueprint,
} from '../store/engineStore.ts';
import {
  assertAnalysisAllowed,
  recordAnalysis,
} from '../stages/render/renderBudget.ts';
import {userBrollFingerprintKey} from '../stages/broll/userBrollDescribe.ts';
import type {
  AnalysisJob,
  AnalysisStage,
  LanguageCode,
} from '../types/blueprint.ts';
import {analyzeVideo} from './analyzeVideo.ts';
import type {AnalyzeInput} from './analyzeVideo.ts';
import type {EditStyleId} from '../lib/editStyles.ts';
import {effectiveFlagsFromEnv, type EffectiveFlags} from '../lib/effectiveFlags.ts';
import {kineticFailClosed, resolveStyleRun, styleOutcome, type StyleRun} from '../lib/styleRun.ts';
import {subjectMatteConfigured} from '../media/personMatte.ts';

const log = stageLogger('analysis-runner');

const MAX_CONCURRENT_ANALYSES = 2;
let active = 0;
const waiting: Array<() => void> = [];

async function acquireSlot(): Promise<() => void> {
  if (active >= MAX_CONCURRENT_ANALYSES) {
    await new Promise<void>(resolve => waiting.push(resolve));
  }
  active += 1;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    active -= 1;
    waiting.shift()?.();
  };
}

export async function startAnalysis(input: {
  userId: string;
  videoUrl: string;
  languageCode: LanguageCode;
  useCache: boolean;
  colorGradeLut?: string;
  styleRecipe?: Record<string, unknown>;
  userBrollUrls?: string[];
  labeledAssetBindings?: import('../stages/broll/labeledAssetBrief.ts').LabeledAssetBinding[];
  /** 2026-11-26: the asks the creator already answered (the job's brief). The re-analysis with uploads binds onto THESE, never onto a fresh AI pick. */
  priorAssetBrief?: import('../stages/broll/labeledAssetBrief.ts').LabeledAssetBrief;
  /** WP55: creator / business brand name (optional). */
  brandName?: string;
  captionStyleGuide?: Record<string, unknown> | null;
  forceSpeakerCutout?: boolean;
  /** A ready transparent talking-head WebM (the RVM matting job's outputUrl); see lib/providedCutout.ts. */
  subjectCutoutUrl?: string;
  directorV2?: boolean;
  northStar?: boolean;
  requestedEdits?: string[] | null;
  captionTemplate?: string | null;
  captionPreset?: string;
  teleprompterClean?: boolean;
  scriptText?: string;
  /**
   * FREE basic-captions path: Groq transcription + caption render only. Forces the
   * `legacy` profile (no speech cuts / AI keep-plan), captions-only edits, no
   * teleprompter clean, and a zero Gemini budget, regardless of PRODUCT_EDIT_PROFILE.
   */
  basicCaptions?: boolean;
  /**
   * Edit style picked in the app (lib/editStyles.ts). With EDIT_STYLES_ENGINE_FLAGS on it is resolved HERE, once, into this job's profile, EffectiveFlags,
   * Gemini cap and cache-key fragment (lib/styleRun.ts); off, the job runs exactly as in Phase 1. Absent: nothing below changes.
   */
  style?: EditStyleId;
  /** What the caller says the video is (lib/footageKind.ts); absent = 'unknown'. Only 'camera' may enter Kinetic V2. */
  footageKind?: FootageKind;
  /** 2026-12-08: this job is a Layered Explainer run (style subject_stage; lib/kineticRouting.ts): layered asset requests on for this job only */
  layeredExplainer?: boolean;
}): Promise<AnalysisJob> {
  const basicCaptions = Boolean(input.basicCaptions);
  if (basicCaptions) {
    input = {...input, requestedEdits: ['captions'], teleprompterClean: false, scriptText: undefined, directorV2: false, northStar: false, userBrollUrls: [], labeledAssetBindings: [], priorAssetBrief: undefined, styleRecipe: undefined, subjectCutoutUrl: undefined, forceSpeakerCutout: false};
  }
  const now = new Date().toISOString();
  const bindingUrls = (input.labeledAssetBindings ?? [])
    .flatMap(binding => [binding.assetUrl, ...(binding.assetUrls ?? [])])
    .map(url => (url || '').trim())
    .filter(Boolean);
  const userBrollUrls = [
    ...(input.userBrollUrls ?? []).filter(Boolean),
    ...bindingUrls,
  ]
    .filter((url, index, all) => all.indexOf(url) === index)
    // 2026-12-08 P5: 60 (was 16) = 12 assets the paid model may describe + 48 that answer a layered asset request (described by the request, no model call). At 16 a creator's
    // 17th+ answer was silently dropped before analysis. Cost is unchanged: describeUserBrollAssets still describes at most 12 by model (and without the layered flag only the
    // first 12 urls are used at all, as before).
    .slice(0, 60);
  const labeledAssetBindings = input.labeledAssetBindings ?? [];
  const scriptKey = (input.scriptText || '').trim().slice(0, 800);
  // WP1: resolved once per job from server configuration (never from the request), so the cache key and the run agree.
  const envProfile = normalizeEditProfile(env.PRODUCT_EDIT_PROFILE);
  const unknownProfile = unrecognizedEditProfile(env.PRODUCT_EDIT_PROFILE);
  if (unknownProfile) log.warn({value: unknownProfile, resolved: envProfile}, 'PRODUCT_EDIT_PROFILE is not legacy, mvp, cuts or polish; using the default (cuts)');
  // Edit styles: a styled job's profile / flags / Gemini cap / key fragment, resolved once (null = unstyled: everything below is exactly the env path).
  const styleRun = input.style
    ? resolveStyleRun({style: input.style, engineFlags: env.EDIT_STYLES_ENGINE_FLAGS, envProfile, env, envGeminiMaxRequests: env.GEMINI_EDIT_MAX_REQUESTS, release: env.V1_KINETIC_RELEASE, ...(input.layeredExplainer ? {layeredExplainer: true} : {})})
    : null;
  const editProfile = styleRun ? styleRun.profile : envProfile;
  // EffectiveFlags (lib/effectiveFlags.ts): every per-job switch, resolved ONCE here and passed down; the pipeline never reads them from env.
  const effectiveFlags = styleRun ? styleRun.flags : effectiveFlagsFromEnv(env, editProfile);
  // WP8I: on polish, the edits the job will really run (an omitted list means the polish default; `all` is its own key), so a change of POLISH_DEFAULT_EDITS or an explicit list never serves a stale blueprint.
  const polishEdits = editProfile === 'polish' ? polishRequestedEdits(input.requestedEdits, effectiveFlags.polishDefaultEdits) : undefined;
  // WP3Z: the graphics decision this request would make now (server flag + Claude budget, the same helpers analyzeVideo uses), computed before the lookup; `off` adds nothing to the key.
  const graphicsAtRequest = requestGraphicsStatus({
    profile: editProfile,
    graphicsFlag: effectiveFlags.motionGraphics,
    capUsd: effectiveFlags.libraryOnlyGraphics ? 0 : env.CLAUDE_EDIT_BUDGET_USD, // library-only styles never call Claude (analyzeVideo disables the bound the same way)
    maxRequests: env.CLAUDE_EDIT_MAX_REQUESTS,
    maxTokensPerCall: env.CLAUDE_EDIT_MAX_TOKENS,
  });
  const fingerprint = fingerprintSource({
    videoUrl: input.videoUrl,
    languageCode: input.languageCode,
    colorGradeLut: input.colorGradeLut,
    styleRecipeKey: input.styleRecipe
      ? JSON.stringify(input.styleRecipe).slice(0, 500)
      : '',
    userBrollKey: userBrollFingerprintKey(userBrollUrls),
    captionStyleKey: input.captionStyleGuide
      ? JSON.stringify(input.captionStyleGuide).slice(0, 400)
      : '',
    forceSpeakerCutout: input.forceSpeakerCutout,
    subjectCutoutKey: normalizeProvidedCutoutUrl(input.subjectCutoutUrl),
    directorV2: input.directorV2,
    northStar: input.northStar,
    requestedEdits: editProfile === 'polish' ? (polishEdits === null ? 'all' : (polishEdits ?? []).slice().sort().join(',')) : (input.requestedEdits ?? []).slice().sort().join(','),
    captionTemplate: input.captionPreset
      ? `${input.captionTemplate ?? ''}|kit:${input.captionPreset}`
      : (input.captionTemplate ?? ''),
    teleprompterClean: Boolean(input.teleprompterClean),
    // A basic-captions blueprint (no cuts) must never be served to, or from, a full-pipeline job of the same video.
    scriptKey: basicCaptions ? 'basic_captions' : scriptKey,
    editProfileKey: profileFingerprintKey(editProfile),
    graphicsKey: graphicsFingerprintKey(graphicsAtRequest),
    styleKey: styleRun?.styleKey,
    // Final freeze: only when this job's kinetic engine flag is on (the one case the field can change the blueprint), so every other key is unchanged
    footageKey: footageFingerprintKey({kineticEngine: effectiveFlags.kineticEngine, footageKind: input.footageKind}),
  });

  const hasUploadedBindings = labeledAssetBindings.some(
    binding => binding.status === 'uploaded',
  );
  // Uploaded labeled assets must not reuse a cached blueprint without those binds.
  const useCache = input.useCache && !hasUploadedBindings;

  // Cache hit costs nothing and must not consume the user's monthly allowance.
  if (useCache) {
    const cached = await loadBlueprintByFingerprint(fingerprint);
    if (cached) {
      // WP3Y: the decision of the run that made this blueprint, copied as stored; absent for an older entry. Never recomputed from today's flag or budget.
      const storedGraphics = await loadBlueprintGraphicsStatus(cached.blueprintId);
      const job: AnalysisJob = {
        analysisJobId: `an_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
        userId: input.userId,
        videoUrl: input.videoUrl,
        languageCode: input.languageCode,
        status: 'done',
        progress: 1,
        createdAt: now,
        updatedAt: now,
        cached: true,
        editProfile, // the profile is part of the cache key, so a hit is a blueprint of this profile
        ...(styleRun ? {style: styleRun.style, styleApplied: styleRun.styleApplied, ...styleOutcomeFor(styleRun, cached, [], (await loadBlueprintStyleReasons(cached.blueprintId)) ?? [])} : {}),
        ...(storedGraphics ? {graphics: storedGraphics} : {}),
        blueprint: cached,
      };
      await saveAnalysisJob(job);
      await grantBlueprintAccess(cached.blueprintId, input.userId);
      log.info({blueprintId: cached.blueprintId}, 'served cached blueprint');
      return job;
    }
  }

  await assertAnalysisAllowed(input.userId);

  const job: AnalysisJob = {
    analysisJobId: `an_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    userId: input.userId,
    videoUrl: input.videoUrl,
    languageCode: input.languageCode,
    status: 'queued',
    progress: 0,
    createdAt: now,
    updatedAt: now,
    cached: false,
    editProfile, // WP3X: from server configuration (or the style's pinned profile), never from the request
    ...(styleRun ? {style: styleRun.style, styleApplied: styleRun.styleApplied} : {}),
  };
  await saveAnalysisJob(job);

  // Basic captions: every Gemini request of the job is refused (zero budget that nested budgets cannot widen).
  const run = (fn: () => Promise<void>) => (basicCaptions ? withNoGemini(fn) : fn());
  void run(() => runAnalysis(job, fingerprint, {
    colorGradeLut: input.colorGradeLut,
    styleRecipe: input.styleRecipe,
    userBrollUrls,
    labeledAssetBindings,
    ...(input.priorAssetBrief ? {priorAssetBrief: input.priorAssetBrief} : {}),
    brandName: input.brandName,
    captionStyleGuide: input.captionStyleGuide,
    forceSpeakerCutout: input.forceSpeakerCutout,
    subjectCutoutUrl: input.subjectCutoutUrl,
    directorV2: input.directorV2,
    northStar: input.northStar,
    requestedEdits: input.requestedEdits,
    captionTemplate: input.captionTemplate,
    captionPreset: input.captionPreset,
    teleprompterClean: input.teleprompterClean,
    scriptText: input.scriptText,
    editProfile,
    effectiveFlags,
    basicCaptions,
    ...(styleRun ? {styleRun} : {}),
    ...(input.footageKind ? {footageKind: input.footageKind} : {}),
  }));
  return job;
}

/** The style outcome of a finished (or cached) styled analysis: blueprint warnings + this run's Gemini refusals + reasons stored with a cached blueprint. */
function styleOutcomeFor(run: StyleRun, blueprint: {stats?: {warnings?: string[]}}, refusedLabels: string[], storedReasons: string[] = []) {
  const outcome = styleOutcome({run, warnings: blueprint.stats?.warnings ?? [], refusedLabels, matteConfigured: subjectMatteConfigured()});
  const degradedReasons = [...new Set([...outcome.degradedReasons, ...(run.engineFlags ? storedReasons : [])])];
  return {degraded: degradedReasons.length > 0, degradedReasons, styleNotes: outcome.styleNotes};
}

/** The Gemini budget of one job: a styled job (engine flags on) gets its style's cap and plan; everything else the env cap exactly as before. */
function geminiBudgetFor(extras: {styleRun?: StyleRun; editProfile?: ProductEditProfile}): GeminiEditBudget | undefined {
  const run = extras.styleRun;
  if (run && run.geminiMaxRequests !== undefined) return createGeminiEditBudget(run.geminiMaxRequests, {plan: run.geminiPlan});
  return geminiBudgetFromLimit(env.GEMINI_EDIT_MAX_REQUESTS, geminiBudgetPlanFor(extras.editProfile));
}

async function runAnalysis(
  job: AnalysisJob,
  fingerprint: string,
  extras: {
    colorGradeLut?: string;
    styleRecipe?: Record<string, unknown>;
    userBrollUrls?: string[];
    labeledAssetBindings?: import('../stages/broll/labeledAssetBrief.ts').LabeledAssetBinding[];
    priorAssetBrief?: import('../stages/broll/labeledAssetBrief.ts').LabeledAssetBrief;
    brandName?: string;
    captionStyleGuide?: Record<string, unknown> | null;
    forceSpeakerCutout?: boolean;
    subjectCutoutUrl?: string;
    directorV2?: boolean;
    northStar?: boolean;
    requestedEdits?: string[] | null;
    captionTemplate?: string | null;
    captionPreset?: string;
    teleprompterClean?: boolean;
    scriptText?: string;
    editProfile?: ProductEditProfile;
    effectiveFlags?: EffectiveFlags;
    basicCaptions?: boolean;
    styleRun?: StyleRun;
    footageKind?: FootageKind;
  },
): Promise<void> {
  // Basic captions run the legacy (no cuts / no director) profile whatever the server profile is.
  if (extras.basicCaptions) {
    extras = {...extras, editProfile: 'legacy'};
  }
  const release = await acquireSlot();
  const patch = async (
    status: AnalysisStage,
    progress: number,
    extra: Partial<AnalysisJob> = {},
  ) => {
    Object.assign(job, extra, {
      status,
      progress,
      updatedAt: new Date().toISOString(),
    });
    await saveAnalysisJob(job);
  };

  try {
    // WP3C: with GEMINI_EDIT_MAX_REQUESTS set (server env only) every Gemini attempt of this job takes a slot; unset, `withGeminiBudget` just runs the job.
    // Edit styles: a styled job (engine flags on) is always capped by its style (lib/editStyles.ts geminiMaxRequests); a refusal makes that stage fall back, never fails the job.
    const geminiBudget = geminiBudgetFor(extras);
    const blueprint = await withGeminiBudget(geminiBudget, () => analyzeVideo(
      {
        videoUrl: job.videoUrl,
        languageCode: job.languageCode,
        userId: job.userId,
        colorGradeLut: extras.colorGradeLut,
        styleRecipe: extras.styleRecipe,
        userBrollUrls: extras.userBrollUrls,
        labeledAssetBindings: extras.labeledAssetBindings,
        ...(extras.priorAssetBrief ? {priorAssetBrief: extras.priorAssetBrief} : {}),
        brandName: extras.brandName,
        captionStyleGuide: extras.captionStyleGuide,
        forceSpeakerCutout: extras.forceSpeakerCutout,
        subjectCutoutUrl: extras.subjectCutoutUrl,
        directorV2: extras.directorV2,
        northStar: extras.northStar,
        requestedEdits: extras.requestedEdits,
        captionTemplate: extras.captionTemplate as AnalyzeInput['captionTemplate'],
        captionPreset: extras.captionPreset,
        teleprompterClean: extras.teleprompterClean,
        scriptText: extras.scriptText,
        basicCaptions: extras.basicCaptions,
        ...(extras.footageKind ? {footageKind: extras.footageKind} : {}),
        // Phase 5.23: a styled job names its editing pipeline (lib/editingPipeline.ts); analyzeVideo enforces it. Unstyled: absent = the env path as before.
        ...(extras.styleRun ? {editingPipeline: extras.styleRun.pipeline} : {}),
        // WP1: empty for the legacy profile; the explicit MVP options otherwise (see lib/productEditProfile.ts).
        ...analyzeOverridesFor(extras.editProfile ?? 'legacy'),
        editProfile: extras.editProfile ?? 'legacy',
        // The job's flags, with the profile this run really uses (basic captions forces legacy above).
        ...(extras.effectiveFlags ? {effectiveFlags: {...extras.effectiveFlags, profile: extras.editProfile ?? 'legacy'}} : {}),
      },
      {
        onStage: (stage, progress) => {
          // Fire-and-forget: a slow store write must not stall the pipeline.
          void patch(stage, progress);
        },
        // WP3X: the server's own graphics decision (flag + Claude budget), recorded on the job record the poll route returns.
        onGraphicsDecision: graphics => {
          void patch(job.status, job.progress, {graphics});
        },
      },
    ));

    // Edit styles: what the pipeline really produced (degraded only on a real fallback). The cap refusals exist only in this run, so they are kept beside the blueprint for a later cache hit.
    const refusedLabels = extras.styleRun?.engineFlags ? Object.keys(geminiBudget?.report().refusedByLabel ?? {}) : [];
    // V1 release mode, fail closed: a Kinetic Typography job that did not get its Kinetic V2 edit FAILS here, before anything is cached or counted against the creator's monthly usage.
    // The end user sees the retryable message; the reason (the warning that explains it) stays in the log and on the job record's details.
    const kineticFailure = extras.styleRun
      ? kineticFailClosed({release: env.V1_KINETIC_RELEASE, run: extras.styleRun, warnings: blueprint.stats?.warnings ?? [], hasKineticSpec: Boolean((blueprint as {kinetic?: unknown}).kinetic)})
      : null;
    if (kineticFailure) {
      log.warn({analysisJobId: job.analysisJobId, style: extras.styleRun?.style, code: kineticFailure.code, detail: kineticFailure.detail}, 'kinetic fail-closed');
      throw new EngineError(kineticFailure.code, kineticFailure.message, {reason: kineticFailure.detail});
    }
    const outcome = extras.styleRun ? styleOutcomeFor(extras.styleRun, blueprint, refusedLabels) : null;
    const capReasons = outcome ? outcome.degradedReasons.filter(reason => reason.startsWith('gemini_cap_reached:')) : [];
    await saveBlueprint(blueprint, fingerprint, {...(job.graphics ? {graphics: job.graphics} : {}), ...(extras.styleRun?.engineFlags ? {styleReasons: capReasons} : {})});
    await grantBlueprintAccess(blueprint.blueprintId, job.userId);
    await recordAnalysis(job.userId);
    if (outcome && outcome.degraded) log.info({analysisJobId: job.analysisJobId, style: extras.styleRun?.style, reasons: outcome.degradedReasons}, 'style degraded');
    await patch('done', 1, {blueprint, ...(outcome ?? {})});
  } catch (error) {
    const engineError = toEngineError(error);
    log.error(
      {analysisJobId: job.analysisJobId, code: engineError.code, error},
      'analysis failed',
    );
    await patch('failed', job.progress, {
      errorCode: engineError.code,
      errorMessage: isEngineError(error)
        ? engineError.message
        : 'AI edit failed. Please try again.',
    });
  } finally {
    release();
  }
}
