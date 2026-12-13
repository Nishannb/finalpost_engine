/**
 * Stages A→D — produce a Timeline Blueprint and stop.
 *
 * Deliberately halting before any render is what makes the economics work: the
 * expensive AI work happens once per source video, and every style change the
 * user makes afterwards is a free client-side re-draw of this same payload.
 */

import {createHash, randomUUID} from 'node:crypto';

import {
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  env,
} from '../config/env.ts';
import {captionMuteRanges, mergeMuteRanges, type MuteRange} from '../lib/captionMute.ts';
import type {RenderSpec} from '../stages/kinetic/schema.ts';
import {FULLSCREEN_OBJECT_POSITION, kineticFinalTextGuard, kineticOwnedComposition, kineticOwnedLanes, kineticOwnedOpening, kineticOwnedOverlays, kineticOwnedText, ledgerDropOwnedText, planKineticForeground, runKineticEngineStage, stillnessInsetsAllowed} from './kineticEngineStage.ts';
import {prepareKineticMatte, type KineticMatteOutcome} from './kineticMatteStage.ts';
import {guardKineticBroll, type SpeakerHeadSource} from '../stages/broll/kineticBrollGuard.ts';
import type {AlphaGrid} from '../stages/kinetic/scene.ts';
import {kineticEngineAllowedFor, resolveFootageKind, type FootageKind} from '../lib/footageKind.ts';
import {applyMatchCutShutter, matchCutShutterHits} from '../stages/kinetic/matchCutShutter.ts';
import {brollCoverageWindows, kineticCaptionMuteRanges, splitKineticSpecForBroll} from '../stages/kinetic/brollCaptionSplit.ts';
import {measureVoiceLufs} from '../stages/kinetic/voiceLoudness.ts';
import {parseOutputFpsMode, resolveOutputFps} from '../lib/outputFps.ts';
import {editingPipelineWarning, pipelineFlagOverrides, pipelineOwns, resolveEditingPipeline, type EditingPipelineSelection} from '../lib/editingPipeline.ts';
import {densityTransitionClip, ensurePolishTransitionDensity, sentenceStartsOf} from '../stages/broll/transitionDensity.ts';
import {schedulePolishSfxHits} from '../lib/polishSfx.ts';
import {loadSfxCatalog, sfxVoiceOffsetLu} from '../lib/sfxCatalog.ts';
import type {MusicBrief, MusicFamily} from '../stages/music/musicBrief.ts';
import {buildBedLoudnessTrack, loudnessCorrectionRange} from '../stages/music/bedLoudness.ts';
import type {DuckEnvelope} from '../stages/music/duckEnvelope.ts';
import {LOOP_THRESHOLD_SEC} from '../stages/music/loopBed.ts';
import {planPlacement} from '../stages/music/personalize.ts';
import {withPlacement, type Placement} from '../stages/music/placement.ts';
import {snapHitsToBeats} from '../stages/music/sfxBeatSnap.ts';
import {buildDuckEnvelope} from '../stages/music/duckEnvelope.ts';
import {saveBlueprintForReplay} from '../stages/music/saveBlueprint.ts';
import {nonPublicBedUrls} from '../stages/music/bedUrls.ts';
import {personalizeEnabled, resolveBedSource, resolveDuckPreset, resolveDuckReleaseSec, resolveMoodPool} from '../stages/music/flags.ts';
import {resolveMusicBed} from '../stages/music/resolveMusicBed.ts';
import {agentsDir as musicAgentsDir, awaitMusicPlan} from '../stages/music/musicSpecialist.ts';
import {measureVoLufs} from '../stages/music/measureVoLufs.ts';
import type {VoiceLoudnessState} from '../stages/music/bgmFailSafe.ts';
import {levelProductionSfx, productionGeneratedBed, productionTranscriptState, resolveHitChannels, voiceTrackFromProbe} from '../stages/music/productionAudioSafety.ts';
import {resolveBgmPolicy} from '../stages/music/bgmPolicy.ts';
import {attachEventSfx, createEventSfxTransport, eventSfxEnabled, eventSfxHostingEnabled, eventSfxLiveOptions, eventSfxMaxUsd, eventSfxPublicRoot, resolveSfxDesign, resolveSfxPlacementPolicy, resolveSfxUnderSpeech} from '../stages/audioDirector/production/eventSfx.ts';
import {measureVoiceActivity} from '../stages/audioDirector/production/voiceActivityProbe.ts';
import {r2SfxObjectStore} from '../stages/audioDirector/production/sfxAssetHost.ts';
import {renderConfigured as lambdaRenderConfigured} from '../stages/render/remotionLambda.ts';
import {playbackFromPlan, toAudioDesign} from '../stages/music/toAudioDesign.ts';
import {ctaWindowsOf, moneyWindowsOf, planVoCutGrammar} from '../stages/broll/voCutGrammar.ts';
import {LOOK_CAPTION_TYPE, pickShortFormLookId, preferVideoEditLook} from '../lib/shortFormLook.ts';
import {polishAccumulateCaptions} from '../lib/polishAccumulateCaptions.ts';
import {impactFxIsEmpty, planImpactFx} from '../lib/polishImpactFx.ts';
import {polishBareCaption} from '../lib/polishBareCaption.ts';
import {EngineError} from '../lib/errors.ts';
import {designFieldsForBlueprint} from '../lib/designTokens.ts';
import {buildDirectorVideoPart, type DirectorVideoPart} from '../media/directorVideo.ts';
import {stageLogger} from '../lib/logger.ts';
import {remapWords} from '../lib/timeRemap.ts';
import {copyLocalFile, downloadToFile, isLocalMediaPath, resolveLocalMediaPath, withWorkspace} from '../lib/tempFiles.ts';
import {denoiseTalkingHeadAudio, extractSpeakerCutout, extractSpeechAudio, probeMedia, sampleFramePalette} from '../media/ffmpeg.ts';
import {buildDenoiseFilter, DENOISE_APPLIED_WARNING, DENOISE_FAILED_WARNING} from '../stages/audio/noiseFilter.ts';
import {analyzeDeliveryAcoustics} from '../stages/audio/deliveryAcoustics.ts';
import {prepareSpeechCuts} from '../stages/audio/speechVad.ts';
import {
  directDeliveryShaping,
  planDeliveryShaping,
} from '../stages/audio/deliveryPlanner.ts';
import {renderDeliveryShaping} from '../stages/audio/deliveryRenderer.ts';
import {planBRoll, captionsOnlyVisualPlan} from '../stages/broll/brollPlanner.ts';
import {
  applyLabeledAssetBindings,
  computeEditReadiness,
  buildLabeledAssetBrief,
  type LabeledAssetBinding,
} from '../stages/broll/labeledAssetBrief.ts';
import type {LabeledAssetSlot} from '../stages/broll/labeledAssetBrief.ts';
import {knownLayeredUploads, layeredExplainerAssetBrief} from '../stages/subjectStage/layeredAssetRequests.ts';
import {composeLayeredExplainerStage, coverBoxToComposition, stageOwnedWindows} from '../stages/subjectStage/layeredExplainerStage.ts';
import {BROLL_DETECTOR_LABEL, detectBrollOpportunities, type BrollOpportunity} from '../stages/broll/brollOpportunities.ts';
import {mergeSpans, subtractSpans, useEachUserAssetOnce} from '../stages/broll/userAssetOnce.ts';
import {geminiDirectorCall, type DirectorCall} from '../stages/kinetic/director.ts';
import {clampStickyEnds, dedupeStatKinetic, dropBubbleOverlays, dropDoubleStatEmphasis, paletteRepeats, refuseOverlappingImages} from '../stages/broll/craftMutualExclusion.ts';
import {planKlipyOverlays} from '../stages/broll/klipyOverlayPlanner.ts';
import {romanizeCaptionWords} from '../stages/broll/romanizeCaptions.ts';
import {describeUserBrollAssets} from '../stages/broll/userBrollDescribe.ts';
import {fillerWarnings, planFillerClipLane} from '../stages/broll/fillerClipLane.ts';
import {preferMediaWarnings, textOnlyOpensWithMediaAvailable} from '../stages/broll/preferMedia.ts';
import {publishImageRuns} from '../stages/broll/imageRunPublish.ts';
import {runTextualMgStage} from '../stages/broll/textualMgStage.ts';
import {TEXTUAL_MG_GRAPHIC_ID_PREFIX} from '../stages/broll/textualMgPublish.ts';
import {MOTION_TEMPLATE_GRAPHIC_ID_PREFIX} from '../stages/broll/motionTemplateCatalog.ts';
import {runMotionTemplateStage} from '../stages/broll/motionTemplateStage.ts';
import {dropEmphasisCoveredByVisualBackend} from '../stages/broll/visualBackend/planVisualBackendBeats.ts';
import {runVisualBackendStage} from '../stages/broll/visualBackend/visualBackendStage.ts';
import {runCraftTemplateStage} from '../stages/broll/craftTemplateStage.ts';
import {brandNameFor, isSocialSlot} from '../stages/broll/kineticAssets.ts';
import {heroBeatsOutsideCoverage, resolveKineticSubject, type KineticForeground} from '../stages/broll/kineticSubject.ts';
import {extractSubjectMatte, subjectMatteConfigured} from '../media/personMatte.ts';
import {remoteRvmConfigured} from '../media/remoteRvm.ts';
import {probeMeanAlpha} from '../media/alphaProbe.ts';
import {collectMatteNeeds, obtainPersonMatte, reconcileDirectorElements} from './personMatteStage.ts';
import {applySubjectStageExclusions, kineticInputsUnderStage, runSubjectStage, subjectStageDirectorRequested, subjectStageDrawnWindows, subjectStagePictureOwnership, subjectStageTextOwnership} from './subjectStageStage.ts';
import {subjectStageDirectionFromDirector} from '../stages/subjectStage/directorChapters.ts';
import {plateFromRgb} from '../stages/kinetic/plate.ts';
import {sampleStillGrid} from '../media/ffmpeg.ts';
import {decodeMatteAlphaGrid} from '../media/alphaGrid.ts';
import type {SubjectStageBlueprint} from '../stages/subjectStage/planSubjectStage.ts';
import type {MatteCoverage} from '../stages/broll/kineticSubject.ts';
import {stat as statFile} from 'node:fs/promises';
import {formatKineticTypeForDirector} from '../stages/broll/kineticTypeCapabilities.ts';
import {LIBRARY_COMPOSITION_IDS} from '../stages/motionDirector/libraryRegistry.ts';
import {mapPolishSkillToMotionTemplateSkill} from '../stages/broll/motionTemplateCatalog.ts';
import {effectiveFlagsFromEnv, withJobFlags, type EffectiveFlags} from '../lib/effectiveFlags.ts';
import {planStillnessFrameInsets} from '../stages/broll/stillnessFrameInsets.ts';
import {labeledAssetWarnings, mediaKindOfUrl, planLabeledAssetPlacements} from '../stages/broll/labeledAssetPlacement.ts';
import {coveredFraction, editorialRunRanges, planEditorialStillMontage} from '../stages/broll/editorialStillMontage.ts';
import {claimBeatQueries, planClaimVisuals} from '../stages/broll/explainerClaims.ts';
import type {EditPalette} from '../stages/broll/editPalette.ts';
import {directEditColors} from '../stages/broll/colorDirector.ts';
import {KINETIC_LED_CONFIG, isMatteBeat, matteBudgetSecForDevice} from '../stages/broll/kineticLedConfig.ts';
import {explainerStockResolver, placeExplainerMedia, planExplainerMount, type ExplainerMountPlan} from '../stages/broll/explainerMount.ts';
import {planNewsroomMgPacing} from '../stages/broll/newsroomMgPacing.ts';
import {planExplainerPacing, resolvePolishSkill} from '../stages/broll/explainerPacing.ts';
import {polishExplainerCaptions} from '../lib/polishExplainerCaptions.ts';
import {planFacelessDocLane} from '../stages/broll/facelessDocLane.ts';
import {resolveTalkingHeadSkillA, talkingHeadCaption, talkingHeadSkillAWarnings, talkingHeadStillOptions} from '../stages/broll/talkingHeadSkillA.ts';
import {findPhotoAsset, stockConfigured} from '../stages/broll/stockSearch.ts';
import {contrastCaptionWithFootage} from '../stages/broll/captionContrast.ts';
import {currentGeminiBudget, geminiBudgetUnconfiguredWarning} from '../lib/geminiEditBudget.ts';
import {absentOpeningHookWarning, applyLegibility, captionSplitHold, captionSplitSpec, dropUngroundedBehindSubject, dropUngroundedGeneratedGraphics, generatedGraphicIsGrounded, groundCanvasTitles, groundInsetText, groundOverlayText, legibleCaption, legibleOnScreenText, openingIsPresent, survivingOpeningBehindSubject, type LegibilitySpec} from '../stages/broll/legibility.ts';
import {ledgerIdOf} from '../stages/broll/planLedger.ts';
import {stampUserBrollIds, userBrollIdByUrl} from '../stages/broll/userBrollContract.ts';
import {shineCaptionDirection} from '../stages/broll/geminiDirector.ts';
import {critiqueAndPatchLayout} from '../stages/layout/layoutCritique.ts';
import {colorDirectionSchema, openingRect, resolveOpening, type OpeningReport} from '../stages/openingPlan/openingPlan.ts';
import {designColorsFromRoles, motionThemeFromRoles, validateColorRoles, type RoleReport} from '../stages/openingPlan/colorRoles.ts';
import {sampleRegionStats, worstOf} from '../stages/openingPlan/regionStats.ts';
import {assertStrictDirectorDeliverables, assertStrictOpeningAccepted, assertStrictProvenance, assessStrictMotion, enforceStrictMotion, strictDegradedWarnings} from './strictOutcome.ts';
import {currentBillingBlock, runWithBillingGuard} from '../lib/billingGuard.ts';
import {stampProvenance} from '../lib/provenance.ts';
import {runMotionGraphicsStage, type MotionGraphicsStageResult} from '../stages/motionDirector/index.ts';
import {defaultMaxGraphics} from '../stages/motionDirector/motionDirector.ts';
import {anthropicGenerator, DEFAULT_MOTION_WORKER_MODEL, estimateClaudeCostUsd, MAX_REPAIR_ATTEMPTS} from '../motionWorker/worker.ts';
import {createBoundedClaudeGenerator} from '../lib/productClaudeBudget.ts';
import {decideClaudeBound, jobGraphicsStatus, libraryOnlyGraphics, type ClaudeBoundDecision, type JobGraphicsStatus, type ProductEditProfile} from '../lib/productEditProfile.ts';
import {classifyContent, profileBlockForVisualDirector, type ContentProfile} from '../stages/contentProfile/contentProfile.ts';
import {artDirectionLines, designFromProfile} from '../stages/contentProfile/artDirection.ts';
import {EditLedger} from '../lib/editLedger.ts';
import {finalizeEdits, recordAnchorChanges, zoomResolutionTrace} from './finalizeEdits.ts';
import {dumpDirectorTrace} from '../lib/directorDump.ts';
import {measureOccupancy, occupancyFromSpeaker, occupancySampleSec} from '../stages/layout/occupancy.ts';
import {dropGraphicsWithBakedText} from '../stages/broll/bakedGraphicText.ts';
import {markUnmeasuredFace, resolveTopAnchors, speakerForMotion} from '../stages/layout/unmeasuredSlots.ts';
import {evaluateFocus, visualContextFromSingleOccupancy} from '../stages/directorV2/visualContext.ts';
import {decideMatteGate, matteGateWarning, TEXT_BEHIND_SKIPPED_WARNING} from '../lib/matteGate.ts';
import {detectSpeakerCutout, type SpeakerCutout} from '../stages/layout/speakerCutout.ts';
import {composeBeautifulLayout} from '../stages/layout/slotCompositor.ts';
import {normalizeLutId} from '../stages/color/luts.ts';
import {autoTrimSilence, keepSegmentsFor} from '../stages/filters/autoTrim.ts';
import {applyAiKeepPlan, requestAiKeepPlan} from '../stages/filters/cutsAiKeepPlan.ts';
import {writeCutsDebugDump} from '../lib/cutsDebugDump.ts';
import {transcriptRetakeExclusions, wordsOutsideRanges} from '../stages/filters/transcriptRetakeTrim.ts';
import {
  mergeTimeRanges,
  nonSpeechExclusions,
  scriptRetakeExclusions,
} from '../stages/filters/scriptRetakeTrim.ts';
import {buildCaptionWords, dropUnmeasuredZoomFocus, resolveDirectedZooms, splitSentences} from '../stages/filters/autoZoom.ts';
import {buildTimeline, round} from '../stages/filters/timeline.ts';
import {transcribeWithPrecompact} from '../stages/transcribe/precompact.ts';
import {uploadSourceVideo} from '../storage/r2.ts';
import {localStorageActive} from '../storage/localStorage.ts';
import {applyProvidedCutout, normalizeProvidedCutoutUrl} from '../lib/providedCutout.ts';
import type {
  AnalysisStage,
  AudioDesign,
  DeliveryShapingClip,
  LanguageCode,
  TimeRange,
  TimelineBlueprint,
} from '../types/blueprint.ts';
import {coerceVideoTemplateRecipe} from '../types/templateRecipe.ts';
import {
  captionGuideToDirection,
  coerceCaptionStyleGuide,
} from '../types/captionStyleGuide.ts';
import {lockCaptionTemplate, defaultRequestedEdits, isCaptionsOnlyEdits, polishRequestedEdits, visualToolkitsRequested} from '../lib/editToolkits.ts';
import {observe} from '../lib/runObserver.ts';
import {resolveKineticIdentity} from '../lib/kineticIdentity.ts';
import {summarizeEditOutcomes} from '../lib/cutawayOutcomes.ts';

const log = stageLogger('pipeline');

/** Source ceiling: 5 minutes at bitrates phones produce, with headroom. */
/** WP7G: cuts profile only, the largest share the transcript retake pass may remove (the module default is 0.3; the analyze merge still caps the total at 0.55). */
const CUTS_RETAKE_MAX_REMOVAL = 0.5;
/** WP7I: timeline-level removal cap when the AI keep-plan was applied (speech removal is capped at 0.55 inside the plan; the rest is silence). */
const CUTS_AI_MAX_TIMELINE_REMOVAL = 0.85;
const MAX_SOURCE_BYTES = 400 * 1024 * 1024;

export type AnalyzeInput = {
  videoUrl: string;
  languageCode: LanguageCode;
  userId: string;
  /** Optional .cube LUT id from ai-video-engine/luts. */
  colorGradeLut?: string;
  /** Optional Kinmel template recipe to bias the director / grades. */
  styleRecipe?: Record<string, unknown>;
  /** Learned caption look from the creator's profile reference video. */
  captionStyleGuide?: Record<string, unknown> | null;
  /** Creator-uploaded B-roll URLs for the director to place. */
  userBrollUrls?: string[];
  /**
   * Labeled-asset UI bindings (slot → uploaded/skipped). Applied onto assetBrief
   * after describe; uploaded asset URLs should also appear in userBrollUrls.
   */
  labeledAssetBindings?: LabeledAssetBinding[];
  /** 2026-11-26: the brief the creator answered (full-edit re-analysis). With the AI B-roll detector on, its asks are reused (no new call) so bindings match by slot id. */
  priorAssetBrief?: import('../stages/broll/labeledAssetBrief.ts').LabeledAssetBrief;
  /** WP55: creator / business brand name for type_logo_reveal (optional; never guessed from the transcript). */
  brandName?: string;
  /** Force speaker-over-B-roll regardless of director choice. */
  forceSpeakerCutout?: boolean;
  /** A ready transparent talking-head WebM (the RVM matting job's outputUrl). When a non-empty http(s) URL is given it IS the cutout: no chroma-key extract, no RVM person matte. Absent = unchanged. */
  subjectCutoutUrl?: string;
  /** Free multi-stage director (perception + story + creative + compiler). */
  directorV2?: boolean;
  /** Opt-in north-star compositor (implies Director v2). */
  northStar?: boolean;
  /** Allowlist of edit toolkits. `undefined` = lean default. `null` = every toolkit. */
  requestedEdits?: string[] | null;
  /**
   * Terminal `--delivery-shaping` / `--no-delivery-shaping`.
   * true = run even if --edits omitted (and skip the monotony gate).
   * false = never run, even when DELIVERY_SHAPING_AUTO is on.
   * omit = follow the --edits allowlist and auto flag.
   */
  forceDeliveryShaping?: boolean;
  /** Optional caption template the Director should honor. */
  captionTemplate?: import('../types/blueprint.ts').CaptionTemplateId | null;
  /**
   * CaptionKit preset for the captions-only burn. When set, this pipeline must
   * not overwrite the look with shineCaptionDirection — CaptionKit owns the style.
   */
  captionPreset?: string;
  noRepair?: boolean;
  /**
   * Teleprompter clean-edit (v1+v2): force silence/filler/cough trim + optional
   * script-aligned retake cuts even when the visual pipeline is captions-only.
   */
  teleprompterClean?: boolean;
  /** Teleprompter script text used for retake detection. */
  scriptText?: string;
  /**
   * FREE basic-captions path (Groq words + caption burn). Hard gate: forces the legacy
   * profile and a captions-only edit list, and switches off speech cuts, the AI keep-plan,
   * denoise, retakes, delivery shaping, Director v1/v2, North Star, B-roll and generated
   * graphics, whatever PRODUCT_EDIT_PROFILE / DIRECTOR_V2 / NORTH_STAR are set to.
   */
  basicCaptions?: boolean;
  /** Generated motion graphics (Gemini briefs → Claude worker). Default: MOTION_GRAPHICS_ENABLED. */
  generatedGraphicsEnabled?: boolean;
  /**
   * Opt-in experiment (Phase 34), programmatic only (not part of any HTTP schema): send the WHOLE video to the Gemini decision calls (the v1 Director's
   * single planning call and the motion Director) as an inline video part, and optionally override the Claude worker's uploader/limits so compiled
   * modules stay local. Both absent: the pipeline is exactly as before.
   */
  directorVideoInput?: boolean;
  /**
   * Opt-in (Phase 35, needs directorVideoInput): the Director also returns an opening plan and semantic colour roles after watching the whole video.
   * They are validated (grounding, placement, contrast against the real footage) and applied as `openingTreatment` + a role-derived design; absent: unchanged.
   */
  openingDirection?: boolean;
  /**
   * Opt-in, programmatic only, default off (Phase 36I; needs strictAiDirection): record who supplied each Director field BEFORE the deterministic fallback completes it, and fail the
   * run when fallback content stands in for a Director field, when every Director item of a field was rejected, or when a requested opening plan is missing. Not reachable from the HTTP
   * API (not in http/schemas.ts); only the Phase 36 runner sets it. Absent: behaviour is unchanged.
   */
  strictProvenance?: boolean;
  /**
   * Opt-in, programmatic only: this run is meant to measure the AI Director, so it must never degrade silently. A terminal billing failure (HTTP 402,
   * "credits depleted") or a Director fallback stops the run with the exact blocker instead of producing a deterministic plan that looks like an AI edit.
   * Absent: the pipeline degrades exactly as before.
   */
  strictAiDirection?: boolean;
  /**
   * Strict runs only. Brief ids of generated graphics the caller explicitly accepts as missing (only for a placement reason: a Director refusal or a conflict-validator drop).
   * Nothing in a brief says a graphic is optional, so absent this list every requested graphic is required and the strict run fails closed (see strictOutcome.ts).
   */
  strictOptionalGraphicIds?: string[];
  motionWorkerOptions?: import('../stages/motionDirector/index.ts').MotionGraphicsStageInput['workerOptions'];
  /**
   * WP1, default off, set only by the product analyze path from server configuration (never by an API caller): creator-supplied B-roll only. No stock search or
   * placement, exact-id asset use, no substitution (see stages/broll/userBrollContract.ts). Absent: behaviour unchanged.
   */
  userBrollOnly?: boolean;
  /** WP1: the product editing profile (lib/productEditProfile.ts). `mvp` makes a Claude spend bound mandatory for generated graphics and lets a failed Director video proxy degrade. Absent = legacy. */
  editProfile?: ProductEditProfile;
  /**
   * Every per-job switch, resolved once per job by the caller (lib/effectiveFlags.ts): read here instead of the global env, because analyses run
   * concurrently. Its `profile` wins over `editProfile` (basicCaptions still forces legacy). Absent = exactly what env says (effectiveFlagsFromEnv).
   */
  effectiveFlags?: EffectiveFlags;
  /**
   * What the caller says the main video is (lib/footageKind.ts): 'camera' | 'screen_recording' | 'unknown'; absent = 'unknown'. Kinetic V2 (POLISH_KINETIC_ENGINE) runs only for
   * explicit 'camera' footage; everything else takes the template path. Read nowhere else, so with the engine flag off it changes nothing.
   */
  footageKind?: FootageKind;
  /**
   * Phase 5.23: the editing pipeline a styled job selected (lib/editingPipeline.ts): 'kinetic_v2' | 'subject_stage' | 'none'. Authoritative for the whole run. Absent (unstyled job) = the
   * env flags decide, at most one pipeline. Any other value fails the job before any stage runs.
   */
  editingPipeline?: EditingPipelineSelection;
};

/** Coarse stage reporting so the app can show real progress, not a spinner. */
export type AnalyzeHooks = {
  onStage?: (stage: AnalysisStage, progress: number) => void;
  /** WP3X: called once, when the server has decided whether generated graphics run (flag + Claude budget). */
  onGraphicsDecision?: (graphics: JobGraphicsStatus) => void;
};

export async function analyzeVideo(
  input: AnalyzeInput,
  hooks: AnalyzeHooks = {},
): Promise<TimelineBlueprint> {
  // The job's flags are also in scope for the stages below (lib/effectiveFlags.ts jobFlag): the same values analyzeVideoUnguarded resolves (only the
  // per-job settings are read through the scope, never the profile). No input flags = the env values, exactly what those stages read before.
  const jobFlags = input.effectiveFlags ?? effectiveFlagsFromEnv(env, input.editProfile ?? 'legacy');
  return withJobFlags(jobFlags, () =>
    input.strictAiDirection ? runWithBillingGuard(() => analyzeVideoUnguarded(input, hooks)) : analyzeVideoUnguarded(input, hooks),
  );
}

/** Stage-boundary check for strict runs: throws the exact billing blocker. A no-op outside a strict run. */
export function assertNoBillingBlock(strict: boolean | undefined, stage: string): void {
  const block = strict ? currentBillingBlock() : null;
  if (block) {
    throw new EngineError('billing_blocked', `AI-directed run stopped at "${stage}": ${block.provider} billing is blocked${block.status ? ` (HTTP ${block.status})` : ''}. No deterministic plan was substituted.`, {stage, ...block});
  }
}

/** Strict runs also refuse a Director that fell back to the deterministic plan for any reason. */
export function assertDirectorRan(strict: boolean | undefined, plan: {directorFallbackReason?: string; warnings: string[]}): void {
  if (strict && (plan.directorFallbackReason || plan.warnings.includes('director_fallback'))) {
    throw new EngineError('broll_failed', `AI-directed run stopped: the visual Director did not run (${plan.directorFallbackReason ?? 'director_fallback'}). No deterministic plan was substituted.`, {stage: 'director'});
  }
}

async function analyzeVideoUnguarded(
  input: AnalyzeInput,
  hooks: AnalyzeHooks = {},
): Promise<TimelineBlueprint> {
  if (input.effectiveFlags && !input.basicCaptions && input.effectiveFlags.profile !== input.editProfile) {
    input = {...input, editProfile: input.effectiveFlags.profile};
  }
  if (input.basicCaptions) {
    input = {
      ...input,
      editProfile: 'legacy',
      requestedEdits: ['captions'],
      teleprompterClean: false,
      scriptText: undefined,
      directorV2: false,
      northStar: false,
      forceDeliveryShaping: false,
      generatedGraphicsEnabled: false,
      userBrollUrls: [],
      labeledAssetBindings: [],
      styleRecipe: undefined,
    };
  }
  const basicCaptions = Boolean(input.basicCaptions);
  // EffectiveFlags: the one per-job view of every switch below (never the global env, never mutated). The profile is the one this job really runs.
  const flags: EffectiveFlags = {...(input.effectiveFlags ?? effectiveFlagsFromEnv(env, input.editProfile ?? 'legacy')), profile: input.editProfile ?? 'legacy'};
  const stage = (name: AnalysisStage, progress: number) =>
    hooks.onStage?.(name, progress);
  const timings: Record<string, number> = {};
  const warnings: string[] = [];
  const startedAll = Date.now();
  // WP8L: on polish a captions-only list (what the HTTP route and the CLI hand over for "no edits named") is expanded like an omitted one; say so once.
  if (input.editProfile === 'polish' && isCaptionsOnlyEdits(input.requestedEdits)) {
    warnings.push(flags.polishDefaultEdits === 'all' ? 'polish_edits_expanded:captions_to_all' : 'polish_edits_expanded:captions_to_lean');
  }
  // WP8I: on polish an omitted edit list means the polish default (not captions-only), the same function the HTTP runner uses for its cache key; every other profile is unchanged.
  const requestedEdits = input.editProfile === 'polish' ? polishRequestedEdits(input.requestedEdits, flags.polishDefaultEdits) : defaultRequestedEdits(input.requestedEdits, env.PIPELINE_MODE);
  // WP7A: the cuts-first profile (lib/productEditProfile.ts). It forces the trim ON (silence, fillers, transcript retakes), reduces background noise, and runs NO visual edit: no Director, no B-roll,
  // no generated or motion graphics, no delivery shaping. Every other profile is unchanged.
  // WP8A: the cuts profile is split into two switches. `speechCutsOn` (cuts AND polish) is Stage A, the speech path: denoise, AI keep-plan, fluency scrub, retakes, forced trim, debug dump.
  // `cutsOnlyVisualsOff` (cuts only) forces every visual stage off. `polish` = Stage A, then the mvp visual editor (`mvpLike`: mvp and polish share every mvp-only behaviour).
  const speechCutsOn = input.editProfile === 'cuts' || input.editProfile === 'polish';
  const cutsOnlyVisualsOff = input.editProfile === 'cuts';
  const polishPath = input.editProfile === 'polish';
  // Phase 5.23: ONE editing pipeline owns this job (lib/editingPipeline.ts), resolved here, before any stage runs. A styled job's pipeline is authoritative; an unstyled job keeps the
  // env path, with at most one pipeline. The owner forces the other pipeline's flags off for the whole run, so neither pipeline can start from a flag. Unknown value = the job fails here.
  const editingPipeline = resolveEditingPipeline({selected: input.editingPipeline, polishPath, flags});
  Object.assign(flags, pipelineFlagOverrides(editingPipeline, flags));
  {
    const pipelineWarning = editingPipelineWarning(editingPipeline);
    if (pipelineWarning) warnings.push(pipelineWarning);
  }
  const mvpLike = input.editProfile === 'mvp' || input.editProfile === 'polish';
  // A client-provided transparent cutout (RVM matting job). '' = not provided: every cutout / matte path below is then exactly as before.
  const providedCutoutUrl = normalizeProvidedCutoutUrl(input.subjectCutoutUrl);
  const visualEditsOn = !cutsOnlyVisualsOff && visualToolkitsRequested(requestedEdits);

  return withWorkspace('analyze', async workspace => {
    // --- Ingest -------------------------------------------------------------
    stage('downloading', 0.05);
    let mark = Date.now();
    const local = isLocalMediaPath(input.videoUrl);
    const extension = local
      ? input.videoUrl.toLowerCase().includes('.mov')
        ? '.mov'
        : '.mp4'
      : '.mp4';
    const sourcePath = workspace.file(`source${extension}`);
    const download = local
      ? await copyLocalFile(input.videoUrl, sourcePath, {maxBytes: MAX_SOURCE_BYTES})
      : await downloadToFile(input.videoUrl, sourcePath, {maxBytes: MAX_SOURCE_BYTES});
    observe(() => ({type: 'source', path: sourcePath, isLocal: local}));
    // Remotion only fetches http(s). A laptop path is copied for ASR, then
    // uploaded so the burn and the phone share the same public URL.
    let publicVideoUrl = input.videoUrl;
    if (local) {
      const uploaded = await uploadSourceVideo(sourcePath, extension);
      publicVideoUrl = uploaded.publicUrl;
    }
    timings.download = Date.now() - mark;
    // Stable per source video (the workspace path and blueprintId are random per run): original path/URL + byte size.
    const musicVideoId = createHash('sha256').update(`${input.videoUrl}|${(await statFile(sourcePath).catch(() => null))?.size ?? 0}`).digest('hex').slice(0, 24);

    mark = Date.now();
    const originalProbe = await probeMedia(sourcePath);
    timings.probe = Date.now() - mark;
    // Post-integration fix: the edit keeps the source frame rate (lib/outputFps.ts) instead of always resampling to 30 fps.
    const fpsDecision = resolveOutputFps(originalProbe.fps, parseOutputFpsMode(env.OUTPUT_FPS_MODE));
    const outputFps = fpsDecision.fps;
    warnings.push(`output_fps:${outputFps}:${fpsDecision.reason}`);

    if (originalProbe.durationSec > env.MAX_SOURCE_DURATION_SEC) {
      throw new EngineError(
        'source_too_long',
        `Video is ${Math.round(originalProbe.durationSec)}s; the limit is ` +
          `${env.MAX_SOURCE_DURATION_SEC}s`,
        {durationSec: round(originalProbe.durationSec)},
      );
    }
    if (!originalProbe.hasAudio) {
      throw new EngineError('no_speech_detected', 'This video has no audio track');
    }

    // --- Stage A ------------------------------------------------------------
    stage('transcribing', 0.25);
    mark = Date.now();
    const audio = await extractSpeechAudio(sourcePath, workspace.file('speech.ogg'));
    timings.audioExtract = Date.now() - mark;

    mark = Date.now();
    // GROQ_PRECOMPACT off (default): identical to transcribeAudio. On: Groq gets speech.groq.ogg with long silences shortened; words come back on the speech.ogg clock.
    const transcription = await transcribeWithPrecompact({
      audioPath: audio.path,
      audioBytes: audio.bytes,
      languageCode: input.languageCode,
      durationSec: originalProbe.durationSec,
      compactPath: workspace.file('speech.groq.ogg'),
    });
    timings.transcribe = Date.now() - mark;
    observe(() => ({type: 'transcript', transcript: transcription.transcript, wordCount: transcription.words.length, detectedLanguage: transcription.detectedLanguage}));

    const recipe = input.styleRecipe
      ? coerceVideoTemplateRecipe(input.styleRecipe)
      : null;
    const captionGuide = coerceCaptionStyleGuide(input.captionStyleGuide);
    const northStar = !basicCaptions && Boolean(input.northStar || flags.northStar);
    const directorV2 = !basicCaptions && Boolean(input.directorV2 || flags.directorV2 || northStar);
    // WP8B: the polish profile works inside an Edit Look (stages/directorV2/editLooks.ts), which lives in the Director v2 Stage 2, so polish runs the v2 visual Director. This switch drives the
    // visual Director only; the LLM delivery direction above keeps reading `directorV2`. Other profiles are unchanged.
    const visualDirectorV2 = directorV2 || polishPath;

    // --- Stage B ------------------------------------------------------------
    stage('filtering', 0.7);
    mark = Date.now();
    const sourceSentences = splitSentences(transcription.words);
    const deliveryDenied = input.forceDeliveryShaping === false || cutsOnlyVisualsOff;
    const deliveryAllowed =
      !deliveryDenied &&
      (input.forceDeliveryShaping === true ||
        requestedEdits == null ||
        requestedEdits.includes('delivery_shaping'));
    const deliveryExplicit = Boolean(
      input.forceDeliveryShaping === true ||
        requestedEdits?.includes('delivery_shaping'),
    );
    if (cutsOnlyVisualsOff) {
      warnings.push('delivery_shaping_skipped:cuts_profile');
    } else if (deliveryDenied) {
      warnings.push('delivery_shaping_skipped:disabled');
    } else if (!deliveryAllowed && requestedEdits != null) {
      warnings.push('delivery_shaping_skipped:not_in_allowlist');
    }
    let deliveryShaping: DeliveryShapingClip | undefined;
    let activeSourcePath = sourcePath;
    let activePublicVideoUrl = publicVideoUrl;
    let activeWords = transcription.words;
    let activeDurationSec = originalProbe.durationSec;

    // WP8A: on polish the automatic delivery pass is not run (it would skip the Stage A trim); only an explicit request runs it.
    if (deliveryAllowed && (deliveryExplicit || (env.DELIVERY_SHAPING_AUTO && !polishPath))) {
      try {
        const acoustic = await analyzeDeliveryAcoustics({
          sourcePath,
          sentences: sourceSentences,
          words: transcription.words,
        });
        const meanMonotony =
          acoustic.sentences.length > 0
            ? acoustic.sentences.reduce(
                (sum, item) => sum + item.monotonyScore,
                0,
              ) / acoustic.sentences.length
            : 0;
        if (deliveryExplicit || meanMonotony >= 0.62) {
          const direction = directorV2
            ? await directDeliveryShaping({
                words: transcription.words,
                acoustic: acoustic.sentences,
                durationSec: originalProbe.durationSec,
                musicPresent: false,
                loudness: acoustic.loudness,
              })
            : undefined;
          const delivery = await planDeliveryShaping({
            words: transcription.words,
            sentences: sourceSentences,
            acoustic: acoustic.sentences,
            sourceDurationSec: originalProbe.durationSec,
            intensity: direction?.intensity,
            preset: direction?.preset,
            explicitOps: direction?.ops,
            useLlmEmphasis:
              flags.deliveryLlmEmphasis &&
              (direction ? direction.useLlmEmphasis : true),
          });
          if (delivery.ops.length > 0) {
            const shapedPath = workspace.file('delivery-shaped.mp4');
            const rendered = await renderDeliveryShaping({
              sourcePath,
              outputPath: shapedPath,
              map: delivery.timeRemap,
              ops: delivery.ops,
              preset: delivery.preset,
              fps: outputFps,
            });
            const uploaded = await uploadSourceVideo(shapedPath, '.mp4');
            activeSourcePath = shapedPath;
            activePublicVideoUrl = uploaded.publicUrl;
            activeWords = remapWords(transcription.words, delivery.timeRemap);
            activeDurationSec = delivery.timeRemap.outputDurationSec;
            deliveryShaping = {
              type: 'delivery_shaping',
              start: 0,
              end: activeDurationSec,
              intensity: delivery.intensity,
              preset: delivery.preset,
              useLlmEmphasis:
                flags.deliveryLlmEmphasis &&
                (direction ? direction.useLlmEmphasis : true),
              ops: delivery.ops,
              timeRemap: delivery.timeRemap,
              acoustic: acoustic.sentences,
              loudnessBefore: acoustic.loudness,
              loudnessAfter: rendered.loudnessAfter,
              summary: delivery.summary,
              reason: direction?.reason ?? delivery.reason,
            };
            warnings.push(...delivery.drops);
          }
        } else {
          warnings.push(
            `delivery_shaping_skipped:expressive:${meanMonotony.toFixed(2)}`,
          );
        }
      } catch (error) {
        log.warn({error}, 'delivery shaping failed; continuing with original timing');
        warnings.push('delivery_shaping_failed');
      }
    }

    // WP7A: cuts profile only. Reduce background noise on the talking-head audio. The audio is replaced by a denoised copy with the SAME video stream and duration, so every word time and cut
    // stays valid (the transcript above was made from the original audio). Any failure (ffmpeg or upload) warns and keeps the original audio: it never fails the edit.
    if (speechCutsOn && env.CUTS_DENOISE_ENABLED) {
      try {
        const denoisedPath = workspace.file('denoised.mp4');
        await denoiseTalkingHeadAudio({
          inputPath: activeSourcePath,
          outputPath: denoisedPath,
          filter: buildDenoiseFilter({reductionDb: env.CUTS_DENOISE_NR_DB, highPassHz: env.CUTS_DENOISE_HIGHPASS_HZ}),
        });
        const uploaded = await uploadSourceVideo(denoisedPath, '.mp4');
        activeSourcePath = denoisedPath;
        activePublicVideoUrl = uploaded.publicUrl;
        warnings.push(DENOISE_APPLIED_WARNING);
      } catch (error) {
        log.warn({error}, 'cuts denoise failed; continuing with the original audio');
        warnings.push(DENOISE_FAILED_WARNING);
      }
    }

    const captionsOnly = !visualEditsOn;
    const teleprompterClean = Boolean(input.teleprompterClean);
    const skipSilenceTrim =
      Boolean(deliveryShaping) ||
      (captionsOnly && !teleprompterClean && !speechCutsOn) ||
      (Boolean(recipe && recipe.trimSilence === false) && !teleprompterClean && !speechCutsOn);

    let cutsAiDebug: NonNullable<Parameters<typeof writeCutsDebugDump>[0]['aiKeepPlan']> | undefined;
    let cutsAiApplied = false;
    let cutsDebugCounts = {droppedTakes: 0, restarts: 0, echoes: 0};
    let trim: {
      keepSegments: Array<{
        sourceStart: number;
        sourceEnd: number;
        outputStart: number;
      }>;
      trimExclusions: TimeRange[];
      removedSec: number;
      skipped?: string;
    };

    if (polishPath && deliveryShaping) {
      warnings.push('polish_stage_a_trim_skipped:delivery_shaped'); // an explicit delivery-shaping request replaced the Stage A trim on polish
    }
    if (skipSilenceTrim) {
      trim = {
        keepSegments: [
          {
            sourceStart: 0,
            sourceEnd: activeDurationSec,
            outputStart: 0,
          },
        ],
        trimExclusions: [],
        removedSec: 0,
        skipped: deliveryShaping
          ? 'delivery_shaped'
          : captionsOnly
            ? 'captions_only'
            : 'template_trim_disabled',
      };
    } else {
      let vad: Awaited<ReturnType<typeof prepareSpeechCuts>> | null = null;
      if (env.VAD_ENABLED) {
        vad = await prepareSpeechCuts({audioPath: audio.path, words: activeWords, durationSec: activeDurationSec});
        if (vad.warning) warnings.push(vad.warning);
        else warnings.push(`vad_speech_regions:${vad.speechRegions?.length ?? 0}`);
        activeWords = vad.words;
      }
      const silence = autoTrimSilence(activeWords, {
        thresholdSec: env.SILENCE_THRESHOLD_SEC,
        paddingSec: env.SILENCE_PADDING_SEC,
        sourceDurationSec: activeDurationSec,
        removeFillers: true,
        aggressiveBackchannel: speechCutsOn, // WP7G: cuts profile cuts glued mid-phrase yeah / yep / yup too
        ...(vad ? {speechRegions: vad.speechRegions, pausePolicy: vad.pausePolicy} : {}),
      });
      const exclusions: TimeRange[] = [...silence.trimExclusions];
      const coughCuts = nonSpeechExclusions(activeWords, {
        paddingSec: env.SILENCE_PADDING_SEC,
      });
      exclusions.push(...coughCuts);

      let retakeDropped = 0;
      let scriptCuts: TimeRange[] = [];
      if (teleprompterClean && (input.scriptText || '').trim()) {
        const retakes = scriptRetakeExclusions(activeWords, input.scriptText || '', {
          sourceDurationSec: activeDurationSec,
          paddingSec: env.SILENCE_PADDING_SEC,
        });
        exclusions.push(...retakes.trimExclusions);
        scriptCuts = retakes.trimExclusions;
        retakeDropped = retakes.droppedTakes;
        if (retakes.droppedTakes > 0) {
          warnings.push(`retakes_dropped:${retakes.droppedTakes}`);
        } else if (retakes.matchedLines < 1) {
          warnings.push('retakes_skipped:no_script_match');
        }
      }

      // WP6A: near-duplicate takes found from the transcript alone (no script needed). Gate: the mvp profile on a full-edits (not captions-only) run, or an explicit teleprompter-clean
      // request. Legacy full-edits runs and lean captions-only runs are unchanged. It judges only the speech the script path has not already cut.
      let transcriptRetakeDropped = 0;
      // WP7I (cuts profile only): ONE text-model call picks the speech that stays. On any failure or guard trip the deterministic retake path below runs as before.
      if (speechCutsOn && env.CUTS_AI_KEEP_PLAN && env.GEMINI_API_KEY) {
        const requested = await requestAiKeepPlan({words: activeWords, sourceDurationSec: activeDurationSec});
        const applied = requested.plan
          ? applyAiKeepPlan({words: activeWords, plan: requested.plan, sourceDurationSec: activeDurationSec})
          : ({ok: false, reason: requested.reason ?? 'model_failed'} as const);
        cutsAiDebug = {
          model: requested.model,
          applied: applied.ok,
          ...(applied.ok ? {} : {skipped: applied.reason}),
          raw: requested.raw,
          normalizedKeep: applied.ok ? applied.keepRanges : [],
          exclusions: applied.ok ? applied.exclusions : [],
        };
        if (applied.ok) {
          exclusions.push(...applied.exclusions);
          cutsAiApplied = true;
          transcriptRetakeDropped = applied.totalWords - applied.keptWords;
          warnings.push(`cuts_ai_keep_plan_applied:${applied.keptWords}/${applied.totalWords}`);
          if (applied.scrub.yeah + applied.scrub.stutter + applied.scrub.dupe + applied.scrub.stuck + applied.scrub.restart > 0) {
            warnings.push(`cuts_ai_keep_plan_post_scrub:yeah=${applied.scrub.yeah},stutter=${applied.scrub.stutter},dupe=${applied.scrub.dupe},stuck=${applied.scrub.stuck},restart=${applied.scrub.restart}`);
          }
        } else {
          warnings.push(`cuts_ai_keep_plan_skipped:${applied.reason}`);
        }
      }
      if ((input.editProfile === 'mvp' && !captionsOnly) || teleprompterClean || speechCutsOn) {
        const transcriptRetakes = transcriptRetakeExclusions(wordsOutsideRanges(activeWords, scriptCuts), {
          sourceDurationSec: activeDurationSec,
          paddingSec: env.SILENCE_PADDING_SEC,
          // WP7G (cuts profile only): a messy one-take must not be under-cut by the 0.3 default; the analyze merge below still refuses to remove more than 55%.
          ...(speechCutsOn ? {maxRemovalFrac: CUTS_RETAKE_MAX_REMOVAL, wholeVideo: true} : {}),
          ...(cutsAiApplied ? {skip: true} : {}), // WP7I: the AI keep-plan already decided what stays
        });
        cutsDebugCounts = {droppedTakes: transcriptRetakes.droppedTakes, restarts: transcriptRetakes.restarts, echoes: transcriptRetakes.echoes ?? 0};
        exclusions.push(...transcriptRetakes.trimExclusions);
        transcriptRetakeDropped = transcriptRetakes.droppedTakes;
        if (transcriptRetakes.droppedTakes > 0) {
          warnings.push(`transcript_retakes_dropped:${transcriptRetakes.droppedTakes}`);
        } else if (transcriptRetakes.skipped === 'would_remove_too_much' || transcriptRetakes.skipped === 'too_many_takes') {
          warnings.push(`transcript_retakes_skipped:${transcriptRetakes.skipped}`);
        }
      }

      if (silence.skipped && retakeDropped < 1 && transcriptRetakeDropped < 1 && coughCuts.length < 1) {
        trim = {
          keepSegments: silence.keepSegments,
          trimExclusions: silence.trimExclusions,
          removedSec: silence.removedSec,
          skipped: silence.skipped,
        };
      } else {
        const merged = mergeTimeRanges(exclusions);
        const keepSegments = keepSegmentsFor(merged, activeDurationSec);
        const removedSec = merged.reduce(
          (total, range) => total + (range.end - range.start),
          0,
        );
        const keptSec = activeDurationSec - removedSec;
        // WP7I: an applied AI keep-plan already passed its own speech-removal guard (55% of spoken time); dead air it also cuts must not trip the timeline cap, so that cap is looser then.
        const maxRemoval = 0.55;
        const removalCap = cutsAiApplied ? CUTS_AI_MAX_TIMELINE_REMOVAL : maxRemoval;
        const minKeepFrac = cutsAiApplied ? 0.2 : 0.4;
        const minKeepSec = 2.5;
        if (
          activeDurationSec > 0 &&
          (removedSec / activeDurationSec > removalCap ||
            keptSec <
              Math.min(
                activeDurationSec,
                Math.max(minKeepSec, activeDurationSec * minKeepFrac),
              ))
        ) {
          // Fall back to silence-only (or intact) if combined cuts are too aggressive.
          trim = {
            keepSegments: silence.keepSegments,
            trimExclusions: silence.trimExclusions,
            removedSec: silence.removedSec,
            skipped: silence.skipped || 'combined_trim_too_aggressive',
          };
          warnings.push('teleprompter_trim_guard:combined_too_aggressive');
        } else {
          trim = {
            keepSegments,
            trimExclusions: merged.map(range => ({
              start: round(range.start),
              end: round(range.end),
            })),
            removedSec: round(removedSec),
          };
        }
      }
    }
    if (trim.skipped) {
      warnings.push(`silence_trim_skipped:${trim.skipped}`);
    }
    const timeline = buildTimeline(trim.keepSegments);
    const captionWordsRaw = buildCaptionWords(activeWords, timeline, trim.trimExclusions);
    const captionWords = await romanizeCaptionWords({
      captionWords: captionWordsRaw,
      words: activeWords,
      transcript: transcription.transcript,
      detectedLanguage: transcription.detectedLanguage,
      languageCode: input.languageCode,
    });
    const sentences = splitSentences(activeWords);
    timings.filters = Date.now() - mark;

    // --- Stage C ------------------------------------------------------------
    stage('sourcing_broll', 0.8);
    mark = Date.now();
    const palette = await sampleFramePalette(
      activeSourcePath,
      workspace.file('swatch.rgb'),
      activeDurationSec,
    );
    // Decide what kind of video this is before any edit is planned.
    const motionGraphicsRequested = !cutsOnlyVisualsOff && (input.generatedGraphicsEnabled ?? flags.motionGraphics);
    // WP1: how Claude calls for this edit are bounded. Legacy without a configured cap is unchanged; mvp without one switches generated graphics off (fail closed).
    // Edit styles (EffectiveFlags.libraryOnlyGraphics): the job's graphics come from the library only, so Claude is disabled for it whatever the budget env says. False = unchanged.
    const claudeBound: ClaudeBoundDecision = flags.libraryOnlyGraphics && motionGraphicsRequested ? {action: 'disabled', reason: 'library_only_style'} : decideClaudeBound({
      profile: input.editProfile ?? 'legacy',
      graphicsOn: motionGraphicsRequested,
      callerSuppliedGenerator: Boolean(input.motionWorkerOptions?.generator),
      capUsd: env.CLAUDE_EDIT_BUDGET_USD,
      maxRequests: env.CLAUDE_EDIT_MAX_REQUESTS,
      maxTokensPerCall: env.CLAUDE_EDIT_MAX_TOKENS,
      defaultMaxRequests: defaultMaxGraphics(timeline.outputDurationSec) * (1 + MAX_REPAIR_ATTEMPTS),
    });
    // WP8E: on polish only, a disabled Claude bound no longer switches graphics off: the motion stage runs for LIBRARY hits only (no Claude call is ever made; a miss is dropped). The job's graphics
    // status then says `library_only`, not `on`. mvp, legacy and cuts are unchanged (fail closed).
    const libraryOnly = libraryOnlyGraphics(input.editProfile, motionGraphicsRequested, claudeBound);
    const claudeAllowed = claudeBound.action !== 'disabled';
    const motionGraphicsOn = motionGraphicsRequested && (claudeAllowed || libraryOnly);
    hooks.onGraphicsDecision?.(jobGraphicsStatus({requested: motionGraphicsRequested, bound: claudeBound, libraryOnly}));
    if (claudeBound.action === 'disabled') {
      warnings.push(`claude_graphics_disabled:${claudeBound.reason}`);
    }
    if (libraryOnly) {
      warnings.push('motion_graphics:library_only');
    }
    // WP5D: on mvp, say so when no Gemini attempt cap is configured (0 / unset means unbounded). A warning only: the job is not refused and the default is unchanged.
    // A job already running inside a budget (an edit style's own cap) is capped whatever the env says; with no budget in scope this is exactly the env reading as before.
    const geminiUncapped = currentGeminiBudget() ? null : geminiBudgetUnconfiguredWarning(input.editProfile, env.GEMINI_EDIT_MAX_REQUESTS);
    if (geminiUncapped) {
      warnings.push(geminiUncapped);
    }
    // The configuration this run actually resolved (caller overrides merged with the environment), not the environment alone.
    observe(() => ({
      type: 'run_config',
      effective: {
        directorV2, northStar, captionsOnly, visualEditsOn, motionGraphicsOn,
        requestedEdits: requestedEdits ? [...requestedEdits] : null,
        languageCode: input.languageCode,
        HOOK_TITLE_POLICY: flags.hookTitlePolicy,
        OCCUPANCY_CONTEXT_V2: flags.occupancyContextV2,
        VISUAL_CONTEXT_V2: flags.visualContextV2,
        GENERATED_TRANSITIONS_ENABLED: flags.generatedTransitions,
        DIRECTOR_V2: directorV2,
        NORTH_STAR: northStar,
        PIPELINE_MODE: env.PIPELINE_MODE,
        ZOOM_SCALE: flags.zoomScale,
        MOTION_GRAPHICS_ENABLED: motionGraphicsOn,
        CONTENT_PROFILE_ENABLED: flags.contentProfile,
        HOOK_DURATION_SEC: flags.hookDurationSec,
        BROLL_MOMENT_COUNT: env.BROLL_MOMENT_COUNT,
        GEMINI_MODEL: env.GEMINI_MODEL,
      },
    }));
    let contentProfile: ContentProfile | null = null;
    if (flags.contentProfile && (visualEditsOn || motionGraphicsOn)) {
      contentProfile = await classifyContent({
        transcript: transcription.transcript,
        durationSec: timeline.outputDurationSec,
        languageCode: transcription.detectedLanguage || input.languageCode,
      });
      if (contentProfile) {
        warnings.push(`content_type:${contentProfile.contentType}`);
        dumpDirectorTrace('00-content-profile', contentProfile);
      }
    }
    assertNoBillingBlock(input.strictAiDirection, 'content_profile');
    const profileDesign = contentProfile ? designFromProfile(contentProfile) : undefined;
    let colorRoles: RoleReport | null = null;
    let directorDesign: import('../types/blueprint.ts').DesignTokens | undefined;
    let ledger = new EditLedger();
    ledger.setProfile(
      contentProfile
        ? {
            present: true,
            contentType: contentProfile.contentType,
            structure: contentProfile.structure,
            density: contentProfile.density,
            mood: contentProfile.mood,
            maxGraphics: contentProfile.policy.maxGraphics,
          }
        : {present: false},
    );
    const occupancyStill = workspace.file('occupancy.jpg');
    const forceSpeakerCutout = Boolean(input.forceSpeakerCutout || flags.forceSpeakerCutout);
    let occupancy = occupancyFromSpeaker(
      {x: 0.18, y: 0.16, w: 0.64, h: 0.62},
      'fallback',
    );
    let userAssetIdByUrl: Map<string, string> | undefined; // WP3B (mvp profile only)
    const solidUserUrls = new Set<string>(); // WP29: described user stills that are solid / near-solid color
    const userAssetSize = new Map<string, {width: number; height: number}>(); // 2026-11-26: Kinetic places vertical assets full-frame, the rest as a split screen
    let broll = captionsOnlyVisualPlan(shineCaptionDirection());
    let zoomTriggers: ReturnType<typeof resolveDirectedZooms> = [];
    let resolvedCutout: SpeakerCutout = {
      available: false,
      keyColor: '#000000',
      similarity: 0.12,
      blend: 0.06,
      speaker: occupancy.speaker,
    };
    let layoutHookAnchor = occupancy.overlayAnchor;
    let layoutCostUsd = 0;
    // Phase C: planning-time matte state. `available` on the planning cutout means a matte is OBTAINABLE (the backdrop is keyable, or RVM is configured); the real asset is obtained later (see "Phase C" below).
    let speakerKeyable = false;
    let planningMatteReason = '';
    let matteOccupancyCtx: {source: typeof occupancy.source; unmeasured: boolean} | null = null;
    const matteExpected = () => Boolean(resolvedCutout.available);

    // Opt-in whole-video input for the Gemini decision calls (never built unless a caller asks and a Gemini stage will run).
    let directorVideo: DirectorVideoPart | undefined;
    if (input.directorVideoInput && (visualEditsOn || motionGraphicsOn)) {
      try {
        directorVideo = await buildDirectorVideoPart(activeSourcePath, workspace.file('director-video.mp4'));
      } catch (error) {
        // WP1: in the product MVP profile a proxy that cannot be built (too large for one request, ffmpeg failure) degrades to the transcript-only Director with a warning
        // instead of failing the whole edit. Strict runs and the legacy profile keep today's behaviour: the error propagates.
        if (input.strictAiDirection || !mvpLike) {
          throw error;
        }
        warnings.push('director_video_unavailable');
        log.warn({error}, 'director video proxy unavailable; using the transcript-only Director');
      }
    }
    if (directorVideo) {
      log.info({bytes: directorVideo.bytes, width: directorVideo.width, height: directorVideo.height, fps: directorVideo.fps}, 'director video proxy built');
      warnings.push(`director_video_input:${directorVideo.bytes}b`);
    }

    if (captionsOnly) {
      const presetId = (input.captionPreset || '').trim();
      if (presetId) {
        // CaptionKit burns this preset. Do not force the karaoke shine look.
        broll = captionsOnlyVisualPlan({
          position: 'bottom',
          bottomFrac: 0.16,
          textColor: '#FFFFFF',
          highlightColor: '#FFFFFF',
          boxColor: null,
          template: 'clean',
          animation: 'scale',
          fontScale: 1,
          uppercase: false,
        });
      } else {
        let caption = shineCaptionDirection();
        if (captionGuide) {
          caption = {
            ...caption,
            ...captionGuideToDirection(captionGuide),
            template: 'karaoke',
            animation: 'highlight',
          };
        }
        caption = contrastCaptionWithFootage(caption, palette);
        caption = lockCaptionTemplate(caption, input.captionTemplate ?? 'karaoke');
        caption = {
          ...caption,
          animation: 'highlight',
          template: caption.template || 'karaoke',
        };
        broll = captionsOnlyVisualPlan(caption);
      }
      timings.broll = Date.now() - mark;
      timings.occupancy = 0;
      timings.layout = 0;
      warnings.push(...broll.warnings);
    } else {
      // 2026-12-08 (POLISH_LAYERED_EXPLAINER_ASSETS, default off): uploads that answer a layered asset request are described by that request + the local probe, with NO model
      // call, so the creator can supply many (stages/subjectStage/layeredAssetRequests.ts knownLayeredUploads). Every other asset: the paid describe, capped at 12, as before.
      const layeredKnown = polishPath && flags.layeredExplainerAssets && pipelineOwns(editingPipeline, 'subject_stage')
        ? knownLayeredUploads(input.labeledAssetBindings ?? [], input.priorAssetBrief)
        : undefined;
      if (layeredKnown?.size) warnings.push(`user_assets:described_by_request:${layeredKnown.size}`);
      const userBrollAssets = await describeUserBrollAssets(
        input.userBrollUrls ?? [],
        workspace,
        layeredKnown?.size ? {known: layeredKnown} : {},
      );
      if (mvpLike) {
        userAssetIdByUrl = userBrollIdByUrl(userBrollAssets);
      }
      for (const asset of userBrollAssets) if (asset.solidLike) solidUserUrls.add(asset.url);
      for (const asset of userBrollAssets) if (asset.width > 0 && asset.height > 0) userAssetSize.set(asset.url, {width: asset.width, height: asset.height});
      if (solidUserUrls.size > 0) warnings.push(`user_broll_solid_stills:${solidUserUrls.size}`);
      if ((input.userBrollUrls?.length ?? 0) > 0 && userBrollAssets.length === 0) {
        warnings.push('user_broll_describe_failed');
      }
      if (input.userBrollOnly) {
        // WP1: the creator's own clips must not vanish silently. Ids are positional (ub_1...), so a failed asset leaves a gap rather than renumbering the rest.
        const requested = new Set((input.userBrollUrls ?? []).map(url => url.trim()).filter(Boolean)).size;
        if (userBrollAssets.length < requested) {
          warnings.push(`user_broll_unavailable:${requested - userBrollAssets.length}`);
        }
      }
      occupancy = await measureOccupancy({
        sourcePath: activeSourcePath,
        durationSec: activeDurationSec,
        stillPath: occupancyStill,
      });
      timings.occupancy = Date.now() - mark;
      // WP3H (mvp profile only): an undetected speaker is unknown. Mark the occupancy so the slot list no longer subtracts the default box, and say so.
      const unmeasured = markUnmeasuredFace(occupancy, input.editProfile);
      occupancy = unmeasured.occupancy;
      warnings.push(...unmeasured.warnings);
      // Experimental (VISUAL_CONTEXT_V2, default off): what the v1 Director is told about the frame it was measured on.
      // One speaker box at one moment, placed on the OUTPUT timeline; everything else is reported as not observed.
      const visualContext =
        flags.visualContextV2 && !visualDirectorV2
          ? visualContextFromSingleOccupancy({
              durationSec: timeline.outputDurationSec,
              keepSegments: timeline.keepSegments,
              sampleSourceSec: occupancySampleSec(activeDurationSec),
              mapSourceToOutput: timeline.mapSourceToOutput,
              occupancy,
            })
          : undefined;
      const detectedCutout = await detectSpeakerCutout(occupancyStill);
      speakerKeyable = detectedCutout.available;
      // Phase C: a matte is obtainable when the backdrop is keyable (chroma, the fast path) OR RVM is configured (any backdrop). Neither = planning stays as before (no behind-subject / depth / cutout).
      const rvmObtainable = !speakerKeyable && subjectMatteConfigured();
      const speakerCutout = {
        ...detectedCutout,
        speaker: occupancy.speaker,
        available: speakerKeyable || rvmObtainable,
        ...(rvmObtainable ? {source: 'rvm' as const} : {}),
        // a provided cutout IS the matte, so planning may use it even when the backdrop is not keyable (absent: unchanged)
        ...(providedCutoutUrl ? {available: true} : {}),
      };
      // WP8C: the planning matte gate (lib/matteGate.ts): a MEASURED speaker and a keyable cutout. On the mvp-like profiles it is reported; on polish it is also what tells the Director (and the Edit Look
      // enforcement) whether a cutout / text-behind / depth element may be planned. The alpha video itself is extracted after planning; the final gate below re-checks it.
      const matteOccupancy = {source: occupancy.source, unmeasured: Boolean(occupancy.unmeasuredSlots)};
      const planningMatte = decideMatteGate({occupancy: matteOccupancy, cutout: {available: speakerCutout.available}});
      if (mvpLike) warnings.push(matteGateWarning(planningMatte));
      planningMatteReason = planningMatte.reason;
      matteOccupancyCtx = matteOccupancy;
      assertNoBillingBlock(input.strictAiDirection, 'speaker_occupancy');
      if (polishPath) warnings.push('polish_craft:standards:on'); // WP54: formatCraftStandardsForDirector() is appended to the creative-director prompt (creativeDirector.designEdit, editLooks = polish)
      // WP55 phase 2: offer KINETIC_TYPE_STORYTELLING to the live Director (same flag, same L1 allowlist as the craft stage; the skill is a pure function of env flags so it can be resolved before planning).
      const kineticOfferSkill = resolvePolishSkill({faceless: Boolean(polishPath && flags.facelessDoc), explainer: Boolean(polishPath && flags.explainerSkill), newsroom: Boolean(polishPath && flags.newsroomMg)}).skill;
      const kineticTypePrompt =
        polishPath && flags.motionTemplates && visualDirectorV2
          ? formatKineticTypeForDirector(mapPolishSkillToMotionTemplateSkill(kineticOfferSkill), new Set<string>(LIBRARY_COMPOSITION_IDS))
          : '';
      if (kineticTypePrompt) warnings.push('kinetic_type:director_offered');
      broll = await planBRoll({
        transcript: transcription.transcript,
        sourceDurationSec: activeDurationSec,
        timeline,
        palette,
        words: activeWords,
        captionWords,
        userBrollAssets,
        occupancy,
        speakerCutout,
        captionStyleGuide: captionGuide,
        forceSpeakerCutout,
        directorV2: visualDirectorV2,
        editLooks: polishPath,
        ...(kineticTypePrompt ? {kineticType: {prompt: kineticTypePrompt}} : {}),
        matteUsable: polishPath ? planningMatte.usable : undefined,
        expectLibraryGraphics: polishPath && motionGraphicsRequested, // WP8X
        videoId: musicVideoId,
        lookBias: polishPath && contentProfile ? {contentType: contentProfile.contentType, density: contentProfile.density, structure: contentProfile.structure, mood: contentProfile.mood} : undefined, // WP8P/WP8S
        northStar,
        directorVideo,
        openingDirection: Boolean(input.openingDirection && directorVideo),
        // Phase 5.29C: the Director v2 story analyst also proposes Subject Stage chapters (spoken titles) and quote cards, only when the Subject Stage can own this run
        ...(subjectStageDirectorRequested({polishPath, flag: flags.subjectStage, owned: pipelineOwns(editingPipeline, 'subject_stage')}) ? {subjectStageDirection: true} : {}),
        userBrollOnly: input.userBrollOnly,
        captureProvenance: Boolean(input.strictAiDirection && input.strictProvenance),
        sourcePath: activeSourcePath,
        workspace,
        requestedEdits,
        captionTemplate: input.captionTemplate ?? null,
        contentProfileBlock: contentProfile ? profileBlockForVisualDirector(contentProfile, artDirectionLines(contentProfile)) : undefined,
        themeColorHints: profileDesign ? [profileDesign.surfaceColor, profileDesign.primaryColor] : undefined,
        noRepair: input.noRepair,
        ...(visualContext ? {visualContext} : {}),
        occupancyAtSec: timeline.mapSourceToOutput(occupancySampleSec(activeDurationSec)),
      });
      timings.broll = Date.now() - mark;
      assertNoBillingBlock(input.strictAiDirection, 'visual_director');
      assertDirectorRan(input.strictAiDirection, broll);
      assertStrictDirectorDeliverables(input.strictAiDirection, {openingRequested: Boolean(input.openingDirection && directorVideo), openingPlanPresent: Boolean(broll.openingRaw?.openingPlan), fallbackSubstitutions: broll.fallbackSubstitutions});
      assertStrictProvenance(Boolean(input.strictAiDirection && input.strictProvenance), broll.directorProvenance, {openingRequested: Boolean(input.openingDirection && directorVideo)});
      warnings.push(...broll.warnings);
      // The editorial Director v2 fell back to its deterministic plan (no key, refused budget, provider error): say so, so a styled job is not reported as a complete AI edit (lib/styleRun.ts styleOutcome).
      if (broll.directorReport?.source === 'fallback') {
        const failure = broll.directorReport.violations?.[0];
        warnings.push(`director_v2:fallback:${String(failure?.code ?? 'unknown').slice(0, 40)}`);
      }
      ledger = broll.ledger ?? ledger;
      if (broll.openingRaw) {
        const parsedColors = colorDirectionSchema.safeParse(broll.openingRaw.colorDirection);
        if (parsedColors.success) {
          colorRoles = validateColorRoles(parsedColors.data.roles);
          const base = profileDesign ?? broll.northStarDesign;
          directorDesign = stampProvenance(
            {
              enabled: true as const,
              contentType: base?.contentType ?? 'other',
              displayFont: base?.displayFont ?? 'space_grotesk',
              motionPreset: base?.motionPreset ?? 'documentary',
              cornerRadius: base?.cornerRadius ?? 16,
              density: base?.density ?? 'balanced',
              ...designColorsFromRoles(colorRoles.roles),
            },
            {primaryColor: 'director', secondaryColor: 'director', inkColor: 'director', surfaceColor: 'director'},
          );
          warnings.push(...colorRoles.corrections.map(c => `color_role_corrected:${c.role}`), ...colorRoles.warnings.map(w => `color_role_warning:${w}`));
        } else {
          warnings.push('color_direction_invalid');
        }
      }

      if (recipe) {
        broll.caption = {
          ...broll.caption,
          template: recipe.captionTemplate,
        };
        broll.hookStyle = recipe.hookStyle;
        broll.suggestedLutIds =
          recipe.suggestedLutIds.length > 0
            ? recipe.suggestedLutIds
            : broll.suggestedLutIds;
        broll.preferredLutId =
          recipe.preferredLutId || broll.preferredLutId || '';
        const keepN = <T,>(items: T[], density: number): T[] => {
          if (items.length === 0) {
            return items;
          }
          const n = Math.max(
            0,
            Math.min(items.length, Math.round(items.length * density)),
          );
          return n <= 0 ? [] : items.slice(0, n);
        };
        broll.clips = keepN(broll.clips, recipe.brollDensity);
        broll.overlays = keepN(broll.overlays, recipe.brollDensity);
        broll.zooms = keepN(broll.zooms, recipe.zoomDensity);
        if (recipe.directorNotes) {
          warnings.push(`template_notes:${recipe.directorNotes.slice(0, 120)}`);
        }
      }

      mark = Date.now();
      const directedCaption = captionGuide && !northStar
        ? {
            ...broll.caption,
            ...captionGuideToDirection(captionGuide),
          }
        : broll.caption;
      const composed = northStar
        ? {
            hookStyle: broll.hookStyle,
            hookAnchor: broll.northStarHookAnchor ?? occupancy.overlayAnchor,
            caption: directedCaption,
            motionGraphics: broll.motionGraphics ?? [],
            overlays: broll.overlays,
            mediaContainers: broll.mediaContainers ?? [],
            semanticEmphasis: broll.semanticEmphasis ?? [],
          }
        : composeBeautifulLayout({
            occupancy,
            hookStyle: broll.hookStyle,
            caption: directedCaption,
            motionGraphics: broll.motionGraphics ?? [],
            overlays: broll.overlays,
            mediaContainers: broll.mediaContainers ?? [],
            semanticEmphasis: broll.semanticEmphasis ?? [],
          });
      const anchorsBefore = {kinetic: [...(broll.motionGraphics ?? [])], emphasis: [...(broll.semanticEmphasis ?? [])]};
      const patched = await critiqueAndPatchLayout({
        stillPath: occupancyStill,
        occupancy,
        plan: {
          hookTitle: broll.hookTitle,
          hookAnchor: composed.hookAnchor,
          hookDurationSec: broll.hookDurationSec,
          caption: composed.caption,
          motionGraphics: composed.motionGraphics,
          overlays: composed.overlays,
          mediaContainers: composed.mediaContainers,
          semanticEmphasis: composed.semanticEmphasis,
        },
      });
      broll.hookStyle = composed.hookStyle;
      broll.caption = lockCaptionTemplate(
        patched.plan.caption,
        input.captionTemplate,
      );
      broll.motionGraphics = patched.plan.motionGraphics;
      broll.overlays = patched.plan.overlays;
      broll.mediaContainers = patched.plan.mediaContainers;
      broll.semanticEmphasis = patched.plan.semanticEmphasis;
      if (occupancy.unmeasuredSlots) {
        // WP3L: an unmeasured face has no side. `top` (which the renderer and the validator read as left in some components and right in others) becomes a top corner no other top-corner
        // element occupies at that time, before the ledger notes the anchors and before the shared validator sees them.
        const topBand = resolveTopAnchors({motionGraphics: broll.motionGraphics ?? [], semanticEmphasis: broll.semanticEmphasis ?? [], overlays: broll.overlays});
        broll.motionGraphics = topBand.motionGraphics;
        broll.semanticEmphasis = topBand.semanticEmphasis;
        broll.overlays = topBand.overlays;
        if (topBand.converted > 0) {
          warnings.push(`top_anchor_converted:${topBand.converted}`);
        }
      }
      recordAnchorChanges(ledger, 'kinetic_text', anchorsBefore.kinetic, broll.motionGraphics);
      recordAnchorChanges(ledger, 'emphasis', anchorsBefore.emphasis, broll.semanticEmphasis);
      layoutHookAnchor = patched.plan.hookAnchor;
      layoutCostUsd = patched.estimatedCostUsd;
      timings.layout = Date.now() - mark;
      warnings.push(`occupancy_${occupancy.source}`);
      warnings.push(`layout_patch:${patched.source}`);
      if (patched.issues.length > 0) {
        warnings.push(
          `layout_issues:${patched.issues.map(issue => issue.kind).join(',')}`,
        );
      }

      zoomTriggers = resolveDirectedZooms({
        directed: broll.zooms,
        words: activeWords,
        timeline,
        scale: flags.zoomScale,
        alreadyOutput: visualDirectorV2,
        trace: zoomResolutionTrace(ledger),
        // VISUAL_CONTEXT_V2: a focus is honoured only if an observation near the zoom contains it (output-time windows).
        ...(flags.visualContextV2
          ? {
              focusEvidence: (_zoom: unknown, window: {start: number; end: number}, focus: {x: number; y: number}) => {
                const decision = evaluateFocus(broll.visualContext, window, focus);
                return decision.ok ? null : decision.reason;
              },
            }
          : {}),
        maxDurationSec: Math.min(3.2, Math.max(2.6, flags.zoomMaxDurationSec)),
        blockedRanges: [
          ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
          ...broll.overlays
            .filter(
              overlay =>
                overlay.layout === 'split' ||
                overlay.layout === 'composite' ||
                overlay.layout === 'cutout',
            )
            .map(overlay => ({start: overlay.start, end: overlay.end})),
          ...(broll.depthOverlays ?? []).map(clip => ({
            start: clip.start,
            end: clip.end,
          })),
          ...(broll.insetReveals ?? []).map(clip => ({
            start: clip.start,
            end: clip.end,
          })),
        ],
      });

      // WP4H: an unmeasured speaker box is a guess; a focus picked against it can crop the real head, so on mvp the zoom stays and its focus goes (default origin).
      const unmeasuredZoom = dropUnmeasuredZoomFocus(zoomTriggers, {profile: input.editProfile, source: occupancy.source});
      zoomTriggers = unmeasuredZoom.triggers;
      if (unmeasuredZoom.dropped > 0) warnings.push(`zoom_focus_unmeasured_dropped:${unmeasuredZoom.dropped}`);

      // Phase C: the real alpha asset is NOT extracted here any more. The motion Director and the opening still have to plan their behind-subject windows (they only need to know a matte is expected, `matteExpected()`),
      // so the asset is obtained after them and before finalizeEdits ("Phase C" below). A provided cutout is already the asset.
      resolvedCutout = providedCutoutUrl ? applyProvidedCutout({...speakerCutout, source: undefined}, providedCutoutUrl) : {...speakerCutout, source: undefined};
      if (providedCutoutUrl) warnings.push('speaker_cutout_provided');
    }

    // --- Kinetic engine v2 (flag-gated; the template Kinetic-Led path below is its fallback) ---
    // The standalone typography engine writes `blueprint.kinetic` from the edit's own words, speaker box and zoom. It runs BEFORE the motion stage so that, when it succeeds, the template Kinetic-Led
    // planning, motion templates and generated graphics (other text systems) are switched off for this job: one text system owns the screen. On any failure nothing changes.
    let kineticEngineSpec: RenderSpec | null = null;
    /** Phase 5: the person foreground of a matte-informed kinetic spec (only when it has behind lines) */
    let kineticEngineForeground: {videoUrl: string; spans: Array<{start: number; end: number}>} | undefined;
    /** 2026-11-28: the RVM matte grid (composition fractions), kept for the Kinetic B-roll guard's split framing */
    let kineticMatteGrid: AlphaGrid | undefined;
    // Final freeze: only footage the caller identified as 'camera' may enter the engine (screen recordings carry burned-in app UI the engine cannot see; unknown is never assumed to be camera).
    const kineticFootageOk = kineticEngineAllowedFor(input.footageKind);
    if (polishPath && flags.kineticEngine && flags.kineticLed && captionWords.length > 0 && !kineticFootageOk) warnings.push(`kinetic_engine:skipped_footage:${resolveFootageKind(input.footageKind)}`);
    // Phase 5.23: only the Kinetic V2 owner reaches here with kineticEngine on (pipelineFlagOverrides turned it off for every other owner, above); the line itself is unchanged.
    if (polishPath && flags.kineticEngine && flags.kineticLed && captionWords.length > 0 && kineticFootageOk) {
      const kineticIdentity = resolveKineticIdentity(input.captionPreset, warnings);
      const engineInput = {
        captionWords: captionWords.map(w => ({text: w.text, start: w.start, end: w.end})),
        fps: outputFps, width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT, durationSec: timeline.outputDurationSec,
        speaker: {box: occupancy.speaker, source: occupancy.source === 'vision' ? 'vision' as const : 'fallback' as const, ...(flags.kineticEngineMotion && broll.speakerSamples?.length ? {samples: broll.speakerSamples, cutFrames: timeline.keepSegments.map(k => Math.round(k.outputStart * outputFps))} : {})},
        sourceSize: {width: originalProbe.width, height: originalProbe.height},
        zoomTriggers, zoomEnabled: true,
        stillPath: occupancyStill, allowThreeD: flags.kineticEngineThreeD, adaptive: flags.kineticEngineAdaptive,
        // V1: with the shutter treatment on, an eligible Match Cut is kept instead of being dropped for owning words it does not draw (stages/kinetic/productionStage.ts keepSwallowingMatchCuts).
        ...(flags.matchCutShutter ? {placementPolicy: {keepSwallowingMatchCuts: true}} : {}),
        // V1: the selected caption preset becomes Kinetic's visual identity (fonts, colours, case, outline, shadow); motion, layout and timing stay Kinetic's.
        ...(kineticIdentity ? {identity: kineticIdentity} : {}),
      };
      // Phase 5 (POLISH_KINETIC_ENGINE_MATTE, default off): an RVM person matte for camera footage (this branch is camera-only), so the solver may place type BEHIND the speaker. Any failure = no matte
      // = the front-only engine exactly as before. A behind line never ships without its foreground: no foreground -> the engine runs again without the matte.
      let kineticMatte: KineticMatteOutcome | null = null;
      if (flags.kineticEngineMatte) {
        if (occupancy.source !== 'vision') warnings.push('kinetic_engine:matte_skipped:no_measured_speaker_box');
        else if (!subjectMatteConfigured()) warnings.push('kinetic_engine:matte_skipped:not_configured');
        else {
          kineticMatte = await prepareKineticMatte({
            sourcePath: activeSourcePath, workDir: workspace.file('kinetic-matte'), keepSegments: timeline.keepSegments, fps: outputFps, outW: OUTPUT_WIDTH, outH: OUTPUT_HEIGHT,
            srcW: originalProbe.width, srcH: originalProbe.height, objectPosition: FULLSCREEN_OBJECT_POSITION, zoomTriggers, zoomEnabled: true,
            durationFrames: Math.ceil(timeline.outputDurationSec * outputFps),
          });
          warnings.push(...kineticMatte.warnings);
          if (kineticMatte.ok) kineticMatteGrid = kineticMatte.matte.grid;
        }
      }
      let engine = await runKineticEngineStage({...engineInput, ...(flags.kineticComposer ? {composer: true, ...(flags.kineticAiPalette ? {aiPalette: true} : {})} : {}), ...(kineticMatte?.ok ? {matte: kineticMatte.matte} : {})});
      warnings.push(...engine.warnings);
      // Kinetic Composer: the type was solved against the composer's final zoom list (kept directed zooms + beat punch-ins), so the blueprint carries exactly that list
      if (engine.composer) zoomTriggers = engine.composer.zoomTriggers.map(z => ({start: z.start, end: z.end, scale: z.scale, ...(z.focus ? {focus: z.focus} : {}), sentenceIndex: z.sentenceIndex}));
      if (engine.spec && kineticMatte?.ok) {
        const fg = planKineticForeground(engine.spec, outputFps, Math.ceil(timeline.outputDurationSec * outputFps));
        if (fg.behindEvents === 0) warnings.push('kinetic_engine:matte_unused:no_behind_events');
        else {
          let url = '';
          if (!fg.ok) warnings.push('kinetic_engine:foreground_spans_incomplete');
          else {
            try {
              url = (await uploadSourceVideo(kineticMatte.foregroundPath, '.webm')).publicUrl;
            } catch (error) {
              warnings.push(`kinetic_engine:foreground_upload_failed:${(error instanceof Error ? error.message : String(error)).slice(0, 80)}`);
            }
          }
          if (url) {
            kineticEngineForeground = {videoUrl: url, spans: fg.spans};
            warnings.push(`kinetic_engine:behind:${fg.behindEvents}_events,${fg.spans.length}_spans`);
          } else {
            warnings.push('kinetic_engine:matte_fallback_front_only');
            engine = await runKineticEngineStage(engineInput);
            warnings.push(...engine.warnings);
          }
        }
      }
      if (engine.spec) {
        // V1: the accepted Match Cut (if any) gets the camera-shutter treatment. Eligibility was decided by the engine; this only marks the event (matchCutShutter.ts).
        kineticEngineSpec = flags.matchCutShutter ? applyMatchCutShutter(engine.spec) : engine.spec;
        flags.kineticLed = false;
        flags.motionTemplates = false;
        flags.motionGraphics = false;
        // Phase 5.14: the engine takes precedence over the Skill B explainer lane. Its per-job flag is turned off HERE, before any of its readers (Subject Stage skill flags, the Skill A
        // resolution, the polish skill lane / WP42 mount), so the lane never runs and never partially runs: the rest of the job is exactly the explainer-off job. Logged; the lane writes no ledger
        // entries on any path, so there is no ledger element to drop (see the Phase 5.14 report).
        const lanes = kineticOwnedLanes({explainerSkill: flags.explainerSkill});
        if (lanes.suppressExplainer) flags.explainerSkill = false;
        warnings.push(...lanes.warnings);
        // Phase 5.13: the removal is recorded in the edit ledger like every other Kinetic V2 text removal
        if (broll.hookTitle) {
          ledgerDropOwnedText(ledger, {hookTitle: true});
          warnings.push('kinetic_engine:hook_title_removed');
        }
        broll.hookTitle = ''; // the engine's opening lockup is the opening: the stack hook would paint over it
      }
    }

    // --- Stage C2: generated motion graphics (opt-in) -------------------------
    // Runs over the finished edit; existing B-roll/overlays/hook take priority.
    // Footage measurement for text legibility (opt-in stages only). Output time -> source time through the keep segments.
    const toSource = (outputSec: number) => {
      const segment = [...timeline.keepSegments].reverse().find(item => item.outputStart <= outputSec) ?? timeline.keepSegments[0];
      return segment ? segment.sourceStart + (outputSec - segment.outputStart) : outputSec;
    };
    const measureOver = async (box: {x: number; y: number; w: number; h: number}, span: {start: number; end: number}) =>
      worstOf(await Promise.all([span.start, (span.start + span.end) / 2, Math.max(span.start, span.end - 0.3)].map(t => sampleRegionStats(activeSourcePath, toSource(t), box))));
    // Strict runs: an opening the resolver will reject is known now (local, deterministic), so stop before the paid motion stage instead of after it.
    if (input.strictAiDirection && broll.openingRaw?.openingPlan) {
      const early = await resolveOpening({
        plan: broll.openingRaw.openingPlan,
        colorDirection: broll.openingRaw.colorDirection,
        transcript: transcription.transcript,
        durationSec: timeline.outputDurationSec,
        hookDurationSec: Math.max(1.5, broll.hookDurationSec || 3),
        ...speakerForMotion(occupancy), // WP3O: the real box for a face; no box and "unknown" for an unmeasured one
        matteUsable: matteExpected(),
        measure: box => measureOver(box, {start: 0, end: Math.max(1.5, broll.hookDurationSec || 3)}),
      });
      assertStrictOpeningAccepted(input.strictAiDirection, early.report);
    }
    // WP33: the Metromedia VO cut grammar (polish only, POLISH_VO_CUT_GRAMMAR): 1-3 word caption groups -> cut times (~0.85 s mean shot), holds only on money / CTA, a chapter card every 15-25 s. Pure plan from the spoken
    // words; it feeds the library seed (chapter cards) and the WP16 transition density (hard-cut anchors) below.
    const voGrammar = polishPath && flags.voCutGrammar
      ? planVoCutGrammar({words: captionWords, durationSec: timeline.outputDurationSec, flags: {moneyWindows: moneyWindowsOf(captionWords), ctaWindows: ctaWindowsOf(captionWords, timeline.outputDurationSec)}})
      : null;
    if (voGrammar) warnings.push(...voGrammar.warnings);
    let motion: MotionGraphicsStageResult | null = null;
    if (kineticEngineSpec) {
      // the kinetic engine owns the screen's text: no template motion stage / generated graphics for this job
    } else if (motionGraphicsOn) {
      mark = Date.now();
      // WP1: when a per-edit bound applies, EVERY Claude call of this edit (first generation and repairs, across concurrent graphics) goes through one budget.
      let boundedClaude: ReturnType<typeof createBoundedClaudeGenerator<{system: string; user: string}, Awaited<ReturnType<ReturnType<typeof anthropicGenerator>>>>> | null = null;
      let workerOptions = input.motionWorkerOptions;
      if (claudeBound.action === 'bounded') {
        const model = process.env.MOTION_WORKER_MODEL || DEFAULT_MOTION_WORKER_MODEL; // the same expression anthropicGenerator uses
        const zero = {inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0};
        let price: {input: number; output: number} | null = null;
        try {
          price = {input: estimateClaudeCostUsd(model, {...zero, inputTokens: 1e6}) / 1e6, output: estimateClaudeCostUsd(model, {...zero, outputTokens: 1e6}) / 1e6};
        } catch {
          price = null; // unpriced model: every reservation is refused (fail closed)
        }
        boundedClaude = createBoundedClaudeGenerator({
          config: claudeBound,
          price,
          generate: (request, maxTokens) => anthropicGenerator({maxTokens})(request),
          costOf: result => estimateClaudeCostUsd(result.model, result.usage),
          describe: result => ({model: result.model, stopReason: result.stopReason, usage: result.usage}),
        });
        workerOptions = {...input.motionWorkerOptions, generator: boundedClaude.generator};
      }
      motion = await runMotionGraphicsStage({
        videoPart: directorVideo,
        workerOptions,
        plateAnchors: broll.plateAnchors, // WP9B: explicit plates the polish plan asked for (e.g. a split with no creator media)
        explainPlates: polishPath && !(input.userBrollUrls ?? []).some(url => url.trim()), // WP9A: no creator B-roll -> one library explain plate per engagement window
        ...(voGrammar && voGrammar.chapterCards.length > 0 ? {chapterCards: voGrammar.chapterCards} : {}), // WP33: chapter cards ride the existing FlashCard seed path
        preferLibrary: polishPath, // WP8D: polish delivers briefs that fit a library composition without a Claude call
        claudeAllowed, // WP8E: false = library hits only; the generator is never called
        isCopyGrounded: content => generatedGraphicIsGrounded({props: {content}}, transcription.transcript), // WP8N
        lookId: [...warnings].reverse().find(warning => warning.startsWith('edit_look:'))?.slice('edit_look:'.length) ?? null, // WP8J: the chosen look, for the library seed's cap
        transcript: transcription.transcript,
        words: captionWords,
        outputDurationSec: timeline.outputDurationSec,
        languageCode: transcription.detectedLanguage || input.languageCode,
        edit: {
          brollClips: broll.clips,
          visualOverlays: broll.overlays,
          insetReveals: broll.insetReveals ?? [],
          depthOverlays: matteExpected() ? broll.depthOverlays ?? [] : [],
          mediaContainers: broll.mediaContainers ?? [],
          motionGraphics: broll.motionGraphics ?? [],
          semanticEmphasis: broll.semanticEmphasis ?? [],
          frameInsets: broll.frameInsets ?? [],
          hookTitle: broll.hookTitle,
          hookStartSec: broll.hookStartSec ?? 0,
          hookDurationSec: broll.hookDurationSec,
        },
        ...speakerForMotion(occupancy), // WP3N: the real box for a face; no box and "unknown" for an unmeasured one
        framePath: occupancyStill,
        captionBottomFrac: broll.caption.bottomFrac ?? undefined,
        captionPosition: broll.caption.position ?? 'bottom',
        contentProfile,
        subjectMatteUsable: matteExpected(),
        ...(colorRoles ? {themeOverride: motionThemeFromRoles(colorRoles.roles), textRoles: {primary_text: colorRoles.roles.primary_text, panel: colorRoles.roles.panel}} : {}),
        measureText: measureOver,
        ledger,
      });
      timings.motionGraphics = Date.now() - mark;
      if (occupancy.unmeasuredSlots) {
        // WP3M: the same conversion once more, now that the motion stage has run, for any anchored element still on `top`. Elements the first pass already converted keep their corner (the
        // function is idempotent and counts them as occupying their side), so no side is flipped. The stage returns generated graphics (box placements) and behind-subject text, which carry
        // no anchor, so today this is a safety net; the ledger is told about any change it does make.
        const lateKinetic = broll.motionGraphics ?? [];
        const lateEmphasis = broll.semanticEmphasis ?? [];
        const late = resolveTopAnchors({motionGraphics: lateKinetic, semanticEmphasis: lateEmphasis, overlays: broll.overlays});
        if (late.converted > 0) {
          broll.motionGraphics = late.motionGraphics;
          broll.semanticEmphasis = late.semanticEmphasis;
          broll.overlays = late.overlays;
          recordAnchorChanges(ledger, 'kinetic_text', lateKinetic, broll.motionGraphics);
          recordAnchorChanges(ledger, 'emphasis', lateEmphasis, broll.semanticEmphasis);
          warnings.push(`top_anchor_converted_after_motion:${late.converted}`);
        }
      }
      if (boundedClaude) {
        // Counts, usage and refusal reasons only (no prompts, outputs or keys).
        const spend = boundedClaude.report();
        dumpDirectorTrace('08-claude-budget', spend);
        warnings.push(`claude_budget:${spend.committedUsd.toFixed(4)}/${spend.capUsd}`);
        if (spend.stoppedBy) {
          warnings.push('claude_budget_stopped');
        }
      }
      assertNoBillingBlock(input.strictAiDirection, 'motion_graphics');
      if (input.strictAiDirection) {
        enforceStrictMotion(true, assessStrictMotion(motion, {optionalIds: input.strictOptionalGraphicIds}), 'motion_graphics');
      }
      warnings.push(...motion.warnings);
      if (motion.suppressHookTitle) broll.hookTitle = ''; // WP10A: the designed open plate is the opening beat; the stack hook would paint over it
    }

    // --- Stage C2b: art-directed opening (opt-in) --------------------------------
    let openingSpec: Awaited<ReturnType<typeof resolveOpening>>['spec'] = null;
    let openingReport: OpeningReport | null = null;
    let openingBehindSubject: Awaited<ReturnType<typeof resolveOpening>>['behindSubject'];
    if (broll.openingRaw?.openingPlan) {
      const hookSec = Math.max(1.5, broll.hookDurationSec || 3);
      const resolved = await resolveOpening({
        plan: broll.openingRaw.openingPlan,
        colorDirection: broll.openingRaw.colorDirection,
        transcript: transcription.transcript,
        durationSec: timeline.outputDurationSec,
        hookDurationSec: hookSec,
        ...speakerForMotion(occupancy), // WP3O: the real box for a face; no box and "unknown" for an unmeasured one
        matteUsable: matteExpected(),
        measure: box => measureOver(box, {start: 0, end: hookSec}),
      });
      openingSpec = resolved.spec;
      openingReport = resolved.report;
      openingBehindSubject = resolved.behindSubject;
      warnings.push(resolved.report.accepted ? `opening_treatment:${resolved.report.delivered}` : `opening_rejected:${resolved.report.rejection}`);
      dumpDirectorTrace('01c-opening-resolution', {report: resolved.report, spec: resolved.spec, behindSubject: resolved.behindSubject ?? null, colorRoles});
    }

    // --- Stage C3: art direction, shared conflict validation, ledger ------------
    const hookAnchor = northStar && broll.northStarHookAnchor ? broll.northStarHookAnchor : layoutHookAnchor;
    // WP2B: legibility of the shipped edit, product `mvp` profile only (never caption-only mode, never the legacy profile). Runs BEFORE the shared conflict validator so
    // it validates the hook band and caption position that are actually drawn, and every text removal is recorded in the ledger (no silent reconciliation gap).
    let legibility: LegibilitySpec | undefined;
    let legibleHookRect: {x: number; y: number; w: number; h: number} | undefined;
    if (mvpLike && !captionsOnly) {
      const legible = applyLegibility({
        hookTitle: broll.hookTitle,
        canvasWidth: OUTPUT_WIDTH,
        canvasHeight: OUTPUT_HEIGHT,
        speakerTopFrac: occupancy.speaker.y,
        speakerSource: occupancy.source,
        caption: broll.caption,
        motionGraphics: broll.motionGraphics ?? [],
        semanticEmphasis: broll.semanticEmphasis ?? [],
        transcript: transcription.transcript,
      });
      for (const item of legible.droppedText) {
        const id = ledgerIdOf(item);
        if (id && ledger.get(id)) {
          ledger.drop(id, 'plan_assembly', 'ungrounded_text');
        }
      }
      // WP3S: the other words a viewer can read are held to the same rule as the motion graphics above (the hook title is not filtered).
      if (motion) {
        const grounded = dropUngroundedGeneratedGraphics(motion.generatedGraphics, transcription.transcript);
        // WP3T: copy that is not in props.content (a headline baked into the component's TSX, a toolkit text treatment's words) is held to the same rule. The worker's validation does not look at it.
        const baked = dropGraphicsWithBakedText(
          grounded.kept,
          new Map((motion.worker?.results ?? []).map(result => [result.id, result.source])),
          new Map((motion.director?.graphics ?? []).map(directed => [directed.brief.id, directed.brief])),
          transcription.transcript,
        );
        for (const { graphic } of baked.dropped) {
          const entry = ledger.findByLabel('generated_graphic', graphic.id, graphic.start);
          if (entry) {
            ledger.drop(entry.id, 'plan_assembly', 'ungrounded_text');
          }
        }
        grounded.kept = baked.kept;
        if (baked.dropped.length > 0) warnings.push(`legibility:baked_graphic_text_dropped:${baked.dropped.length}`);
        const behind = dropUngroundedBehindSubject(motion.behindSubjectTexts, transcription.transcript);
        for (const graphic of grounded.dropped) {
          const entry = ledger.findByLabel('generated_graphic', graphic.id, graphic.start);
          if (entry) {
            ledger.drop(entry.id, 'plan_assembly', 'ungrounded_text');
          }
        }
        for (const text of behind.dropped) {
          const entry = ledger.find('generated_graphic', text.start, 0.001);
          if (entry) {
            ledger.drop(entry.id, 'plan_assembly', 'ungrounded_text');
          }
        }
        if (grounded.dropped.length > 0 || baked.dropped.length > 0 || behind.dropped.length > 0) {
          motion = {...motion, generatedGraphics: grounded.kept, behindSubjectTexts: behind.kept};
          if (grounded.dropped.length > 0) warnings.push(`legibility:ungrounded_generated_graphics_dropped:${grounded.dropped.length}`);
          if (behind.dropped.length > 0) warnings.push(`legibility:ungrounded_behind_subject_text_dropped:${behind.dropped.length}`);
        }
      }
      const overlayText = groundOverlayText(broll.overlays, transcription.transcript, captionWords);
      for (const overlay of overlayText.dropped) {
        const id = ledgerIdOf(overlay);
        if (id && ledger.get(id)) {
          ledger.drop(id, 'plan_assembly', 'ungrounded_text');
        }
      }
      broll.overlays = overlayText.overlays;
      if (overlayText.dropped.length > 0) warnings.push(`legibility:ungrounded_overlay_dropped:${overlayText.dropped.length}`);
      if (overlayText.cleared.length > 0) warnings.push(`legibility:ungrounded_overlay_text_cleared:${overlayText.cleared.length}`);
      if (overlayText.contextMismatched && overlayText.contextMismatched.length > 0) {
        warnings.push(`legibility:context_mismatch_dropped:${overlayText.contextMismatched.length}`);
      }
      // WP4G: a media container's canvas title and an inset graphic's text / stat label are held to the same rule. Nothing is dropped (the container and the reveal stay, with their times and colours), so there is no ledger entry.
      const canvasTitles = groundCanvasTitles(broll.mediaContainers ?? [], transcription.transcript);
      broll.mediaContainers = canvasTitles.containers;
      if (canvasTitles.cleared.length > 0) warnings.push(`legibility:ungrounded_canvas_title_cleared:${canvasTitles.cleared.length}`);
      const insetText = groundInsetText(broll.insetReveals ?? [], transcription.transcript);
      broll.insetReveals = insetText.insetReveals;
      if (insetText.cleared.length > 0) warnings.push(`legibility:ungrounded_inset_text_cleared:${insetText.cleared.length}`);
      if (!openingSpec) {
        broll.hookTitle = legible.hookTitle; // an art-directed opening replaces the standard hook, so the hook text is left alone then
      }
      broll.caption = legible.caption;
      broll.motionGraphics = legible.motionGraphics;
      broll.semanticEmphasis = legible.semanticEmphasis;
      legibility = openingSpec ? {...legible.legibility, hook: undefined} : legible.legibility;
      const fit = legibility.hook;
      if (fit && !openingSpec) {
        legibleHookRect = {x: (1 - fit.widthFrac) / 2, y: fit.topFrac, w: fit.widthFrac, h: fit.heightFrac};
      }
      warnings.push(...legible.warnings);
    }
    // --- Phase C: the person matte for the Director's elements (text behind the speaker, depth overlays, the cutout layout) -----------------------------------------------------------------------------
    // Planning only EXPECTED a matte. Now that the windows are known (B-roll plan + motion Director + opening) and before finalizeEdits, the asset is obtained: a chroma key when the backdrop is keyable (and its
    // alpha passes a sanity check), otherwise RVM over just the merged windows, trimmed to the matted-footage budget (cached; shared RVM slot). What the asset cannot draw is dropped and reported: no asset, no
    // behind-subject element. A provided cutout is already the asset (full coverage).
    let personCoverage: MatteCoverage | undefined;
    let personMatteSec = 0;
    let behindForFinalize = [...(motion?.behindSubjectTexts ?? [])];
    let openingBehindForFinalize = openingBehindSubject;
    // --- SUBJECT STAGE (style subject_stage, POLISH_SUBJECT_STAGE; default OFF) ------------------------------------------------------------------------------------------------------------------------------
    // Same outer gate as kinetic-led (polish profile + motion templates + the motion stage) and talking-head polish only. The stage needs the person over the WHOLE run (provided cutout | chroma | RVM on mps / cuda, or CPU
    // for <= 45 s); without a usable matte it stays OFF and every field below is exactly what it was. When it runs it owns "behind the speaker": text-behind, depth overlays, inset reveals and the cutout layout are
    // cleared, and kinetic-led is forced off for the run (no hero behind her, no competing subjectForeground). Warnings: polish_subject_stage:on | off | skipped:<reason>.
    let subjectStagePayload: SubjectStageBlueprint | undefined;
    const subjectStageDirection = subjectStageDirectionFromDirector(broll.subjectStageRaw);
    if (broll.subjectStageRaw !== undefined) warnings.push(`subject_stage:director_direction:${subjectStageDirection ? 'given' : 'none'}`);
    let subjectStageRequestedCutaways: NonNullable<Awaited<ReturnType<typeof runSubjectStage>>['requestedCutaways']> = [];
    {
      const stage = await runSubjectStage({
        flag: flags.subjectStage,
        polishPath,
        owned: pipelineOwns(editingPipeline, 'subject_stage'), // Phase 5.23: only the owning pipeline may run the stage
        selected: editingPipeline.source === 'selected' && pipelineOwns(editingPipeline, 'subject_stage'),
        motionTemplates: flags.motionTemplates,
        motionPresent: Boolean(motion),
        skillFlags: {faceless: flags.facelessDoc, explainer: flags.explainerSkill, newsroom: flags.newsroomMg},
        durationSec: timeline.outputDurationSec,
        rvmConfigured: subjectMatteConfigured(),
        rvmDevice: env.RVM_DEVICE,
        rvmRemote: remoteRvmConfigured(),
        keyable: speakerKeyable,
        providedCutout: Boolean(providedCutoutUrl),
        captionWords,
        keepSegments: timeline.keepSegments,
        activeSourcePath,
        ...(providedCutoutUrl ? {providedCutoutUrl, providedVerify: {download: async (url: string, dest: string) => { await downloadToFile(url, dest, {maxBytes: 200 * 1024 * 1024, timeoutMs: 60_000}); }, path: workspace.file('subject-stage-provided.webm')}} : {}),
        chromaPath: workspace.file('subject-stage-chroma.webm'),
        rvmPath: workspace.file('subject-stage-matte.webm'),
        deps: {
          rvmConfigured: subjectMatteConfigured(),
          extractChroma: async outputPath => {
            await extractSpeakerCutout({inputPath: activeSourcePath, outputPath, keyColor: resolvedCutout.keyColor, similarity: resolvedCutout.similarity, blend: resolvedCutout.blend});
          },
          probeAlpha: probeMeanAlpha,
          fileBytes: async path => (await statFile(path)).size,
          upload: (localPath, extension) => uploadSourceVideo(localPath, extension),
          extractRvm: extractSubjectMatte,
        },
        // Phase 5.24: the editorial design inputs, only for the Subject Stage owner (the measured occupancy box mapped like the Kinetic V2 scene; the plate sampled like the Kinetic V2 engine)
        ...(pipelineOwns(editingPipeline, 'subject_stage')
          ? {
              design: {
                speaker: {box: occupancy.speaker, source: occupancy.source === 'vision' ? ('vision' as const) : ('fallback' as const)},
                srcW: originalProbe.width, srcH: originalProbe.height, outW: OUTPUT_WIDTH, outH: OUTPUT_HEIGHT, objectPosition: FULLSCREEN_OBJECT_POSITION,
                plate: await sampleStillGrid(occupancyStill, 16).then(plateFromRgb).catch(() => null),
                // Phase 5.25: the cutout in composition space (speaker protection, measured area, reliable intervals)
                decodeAlpha: decodeMatteAlphaGrid, zoomTriggers, fps: outputFps,
                // Phase 5.29C: the Director's chapters / quotes (Director v2 `subject_stage`, word ids -> caption-word indices), validated inside the stage. No Director answer =
                // no direction: the validated deterministic quotes only, exactly as before.
                ...(subjectStageDirection ? {direction: subjectStageDirection} : {}),
              },
            }
          : {}),
      });
      warnings.push(...stage.warnings);
      if (!stage.active) personMatteSec += stage.matteSec; // Phase 5.27C: a stage that stepped aside after matting (nothing_placed) still spent the matte time
      if (stage.active && stage.payload) {
        subjectStagePayload = stage.payload;
        subjectStageRequestedCutaways = stage.requestedCutaways ?? [];
        personMatteSec += stage.matteSec;
        if (flags.kineticLed) warnings.push('polish_subject_stage:kinetic_led_yielded');
        const cleared = applySubjectStageExclusions({behind: behindForFinalize, opening: openingBehindSubject ?? null, depth: broll.depthOverlays ?? [], insetReveals: broll.insetReveals ?? [], overlays: broll.overlays});
        const ledgerDrop = (type: Parameters<typeof ledger.find>[0], start: number) => {
          const entry = ledger.find(type, start, 0.05);
          if (entry) ledger.drop(entry.id, 'plan_assembly', 'subject_stage');
        };
        for (const item of cleared.dropped.behind) ledgerDrop('behind_subject_text', item.start);
        for (const item of cleared.dropped.depth) ledgerDrop('depth_overlay', item.start);
        for (const item of cleared.dropped.insetReveals) ledgerDrop('inset_reveal', item.start);
        for (const item of cleared.dropped.cutouts) ledgerDrop('cutout', item.start);
        behindForFinalize = cleared.behind;
        if (motion) motion = {...motion, behindSubjectTexts: cleared.behind};
        if (cleared.openingDropped) openingBehindForFinalize = undefined; // `openingBehindSubject` stays set: the "no opening hook" check below still reports a missing title honestly
        broll.depthOverlays = cleared.depth;
        broll.insetReveals = cleared.insetReveals;
        broll.overlays = cleared.overlays;
        const droppedCount = cleared.dropped.behind.length + cleared.dropped.depth.length + cleared.dropped.insetReveals.length + cleared.dropped.cutouts.length + (cleared.openingDropped ? 1 : 0);
        if (droppedCount > 0) warnings.push(`subject_stage:excluded:${droppedCount}`);
      }
    }
    {
      const needs = collectMatteNeeds({
        openingBehind: openingBehindSubject ?? null,
        behindTexts: behindForFinalize,
        depthOverlays: polishPath ? broll.depthOverlays ?? [] : [], // a depth overlay alone only triggers an extraction on polish (as before)
        cutoutOverlays: broll.overlays.filter(overlay => overlay.layout === 'cutout'),
      });
      const outcome = providedCutoutUrl
        ? null
        : await obtainPersonMatte({
            needs,
            keyable: speakerKeyable,
            force: forceSpeakerCutout,
            keepSegments: timeline.keepSegments,
            activeSourcePath,
            chromaPath: workspace.file('speaker-cutout.webm'),
            rvmPath: workspace.file('person-matte.webm'),
            budgetSec: matteBudgetSecForDevice(env.RVM_DEVICE),
            deps: {
              rvmConfigured: subjectMatteConfigured(),
              extractChroma: async outputPath => {
                await extractSpeakerCutout({inputPath: activeSourcePath, outputPath, keyColor: resolvedCutout.keyColor, similarity: resolvedCutout.similarity, blend: resolvedCutout.blend});
              },
              probeAlpha: probeMeanAlpha,
              fileBytes: async path => (await statFile(path)).size,
              upload: (localPath, extension) => uploadSourceVideo(localPath, extension),
              extractRvm: extractSubjectMatte,
            },
          });
      if (outcome) {
        warnings.push(...outcome.warnings);
        if (outcome.videoUrl) resolvedCutout = {...resolvedCutout, available: true, videoUrl: outcome.videoUrl};
        if (outcome.source === 'rvm') {
          personCoverage = outcome.coverage ?? undefined;
          personMatteSec = outcome.matteSec;
        }
      }
      const coverage: MatteCoverage | null = outcome ? outcome.coverage : {kind: 'all'};
      const reconciled = reconcileDirectorElements({behind: behindForFinalize, opening: openingBehindSubject ?? null, depth: broll.depthOverlays ?? [], cutouts: broll.overlays.filter(overlay => overlay.layout === 'cutout'), coverage});
      const dropFromLedger = (type: Parameters<typeof ledger.find>[0], start: number) => {
        const entry = ledger.find(type, start, 0.05);
        if (entry) ledger.drop(entry.id, 'plan_assembly', reconciled.why);
      };
      for (const item of reconciled.behind.dropped) dropFromLedger('behind_subject_text', item.start);
      for (const item of reconciled.depth.dropped) dropFromLedger('depth_overlay', item.start);
      for (const item of reconciled.cutouts.dropped) dropFromLedger('cutout', item.start);
      if (reconciled.behind.dropped.length > 0) {
        behindForFinalize = reconciled.behind.kept;
        if (motion) motion = {...motion, behindSubjectTexts: reconciled.behind.kept};
      }
      if (reconciled.openingDropped) openingBehindForFinalize = undefined; // `openingBehindSubject` stays set, so the "no opening hook" check below still reports the missing title honestly
      if (reconciled.depth.dropped.length > 0) broll.depthOverlays = reconciled.depth.kept;
      if (reconciled.cutouts.dropped.length > 0) {
        const droppedCutouts = new Set<unknown>(reconciled.cutouts.dropped);
        broll.overlays = broll.overlays.filter(overlay => !droppedCutouts.has(overlay));
      }
      warnings.push(...reconciled.warnings);
      // WP8C final gate (same wording as before): reported only when it differs from the planning answer.
      if (matteOccupancyCtx) {
        const finalMatte = decideMatteGate({occupancy: matteOccupancyCtx, cutout: {available: matteExpected()}, ...(typeof outcome?.confidence === 'number' ? {confidence: outcome.confidence} : {}), extract: {attempted: Boolean(outcome?.attempted), videoUrl: resolvedCutout.videoUrl}});
        if (mvpLike && finalMatte.reason !== planningMatteReason) warnings.push(matteGateWarning(finalMatte));
      }
      if (mvpLike && reconciled.textBehindSkipped) warnings.push(TEXT_BEHIND_SKIPPED_WARNING);
      // the blueprint must not claim a usable matte that was only EXPECTED while planning; a keyable backdrop keeps its old meaning of `available`
      resolvedCutout = {...resolvedCutout, available: speakerKeyable || Boolean(resolvedCutout.videoUrl)};
    }
    const finalized = finalizeEdits({
      ledger,
      contentProfile,
      existingDesign: broll.northStarDesign,
      ...(directorDesign ? {directorDesign} : {}),
      footageLuminance: palette.luminance,
      captionLocked: Boolean(captionGuide),
      durationSec: timeline.outputDurationSec,
      hook: {
        text: broll.hookTitle,
        start: broll.hookStartSec ?? 0,
        end: (broll.hookStartSec ?? 0) + Math.max(1.2, broll.hookDurationSec || 0),
        anchor: hookAnchor,
      },
      // The opening's drawn box (not the legacy corner slot) and any behind-subject text take part in conflict validation.
      ...(openingSpec
        ? {opening: {start: openingSpec.startSec, end: openingSpec.startSec + openingSpec.durationSec, rect: openingRect(openingSpec)}}
        : legibleHookRect
          ? {opening: {start: broll.hookStartSec ?? 0, end: (broll.hookStartSec ?? 0) + Math.max(1.2, broll.hookDurationSec || 0), rect: legibleHookRect}}
          : {}),
      behindSubjectTexts: [...behindForFinalize, ...(openingBehindForFinalize ? [openingBehindForFinalize] : [])],
      caption: broll.caption,
      brollClips: broll.clips,
      visualOverlays: broll.overlays,
      insetReveals: broll.insetReveals ?? [],
      frameInsets: broll.frameInsets ?? [],
      mediaContainers: broll.mediaContainers ?? [],
      motionGraphics: broll.motionGraphics ?? [],
      semanticEmphasis: broll.semanticEmphasis ?? [],
      depthOverlays: resolvedCutout.videoUrl ? broll.depthOverlays ?? [] : [],
      transitions: broll.transitions,
      zoomTriggers,
      generatedGraphics: motion?.generatedGraphics ?? [],
      speaker: {box: occupancy.speaker, source: occupancy.source},
      speakerCutout: resolvedCutout,
    });
    broll.caption = finalized.caption;
    broll.motionGraphics = finalized.motionGraphics;
    broll.semanticEmphasis = finalized.semanticEmphasis;
    if (legibility) {
      // The shared palette step (finalizeEdits) may recolour text, so the contrast guarantees are re-applied to its result. Recolouring never changes an edit's count or timing.
      broll.caption = legibleCaption(broll.caption).caption;
      legibility = {...legibility, captions: captionSplitSpec(broll.caption)}; // the palette step may have changed the highlight colour
      const hold = captionSplitHold(outputFps);
      if ('frames' in hold) {
        legibility = {...legibility, captions: {...legibility.captions, splitHoldFrames: hold.frames}};
      } else {
        warnings.push(`legibility:${hold.skipped}`);
      }
      const text = legibleOnScreenText({motionGraphics: broll.motionGraphics, semanticEmphasis: broll.semanticEmphasis});
      broll.motionGraphics = text.motionGraphics;
      broll.semanticEmphasis = text.semanticEmphasis;
      if (text.recolored > 0) {
        warnings.push(`legibility:text_recolored:${text.recolored}`);
      }
      // WP4W/WP4X/WP5C: name the state where the first seconds show no title: no opening treatment spec, no behind-subject opening that SURVIVED the shared validator
      // (finalized.behindSubjectTexts), and the hook title that is written on the blueprint is empty. Computed after finalizeEdits so a later removal is seen. Nothing is invented.
      const survivedBehind = survivingOpeningBehindSubject(openingBehindSubject, finalized.behindSubjectTexts);
      const noOpeningHook = absentOpeningHookWarning(openingIsPresent(openingSpec, survivedBehind), broll.hookTitle);
      if (noOpeningHook) warnings.push(noOpeningHook);
    }
    broll.frameInsets = finalized.frameInsets;
    broll.mediaContainers = finalized.mediaContainers;
    if (kineticEngineSpec) {
      // The engine places type in composition space against the speaker's FULL-FRAME box (plus the punch-in zoom it models). Two tracks move the SPEAKER ALONE (MediaContainerFrame, InsetRevealTrack wrap
      // only the speaker layer), so the type would stay put while the person moves: they are dropped while the engine owns the edit (recorded; the template path keeps them).
      // Final freeze (Kinetic V2 visual sign-off, E1/E2): a frame inset is ALSO dropped. FrameInsetFrame (remotion FrameInsetTrack.tsx) is a smaller crop window (overflow hidden): the picture's
      // AbsoluteFill layers shrink into it, but the kinetic track keeps its absolute full-frame pixel positions (KineticTrack.tsx), so type near an edge is clipped ("chase" lost its "e") and the
      // face keep-out the engine solved no longer lines up with the shrunken speaker. The template path keeps every inset; the stillness insets added later are skipped for the same reason.
      const owned = kineticOwnedComposition({mediaContainers: broll.mediaContainers, insetReveals: broll.insetReveals, frameInsets: broll.frameInsets});
      if (owned.dropSpeakerTransforms) {
        broll.mediaContainers = [];
        broll.insetReveals = [];
      }
      if (owned.dropFrameInsets) broll.frameInsets = [];
      warnings.push(...owned.warnings);
      // Phase 5.12 (G0): one text system owns the screen. Stage-2 text cards and semantic emphasis were the two text systems still reaching the blueprint next to the engine (emphasis draws
      // ABOVE the kinetic type, neither is known to the engine's solver). Every removal is recorded in the ledger, the same way the other text removals above are.
      const ownedText = kineticOwnedText({motionGraphics: broll.motionGraphics, semanticEmphasis: broll.semanticEmphasis});
      ledgerDropOwnedText(ledger, {items: [...(ownedText.dropMotionGraphics ? broll.motionGraphics ?? [] : []), ...(ownedText.dropSemanticEmphasis ? broll.semanticEmphasis ?? [] : [])]});
      if (ownedText.dropMotionGraphics) broll.motionGraphics = [];
      if (ownedText.dropSemanticEmphasis) broll.semanticEmphasis = [];
      warnings.push(...ownedText.warnings);
      // Phase 5.13: the remaining stage-2 text that survived finalizeEdits. Text overlays (lockup / stat / banner / chip / bubble, text plates) go, picture overlays stay untouched; the art-directed
      // opening lockup and the behind-subject text go (it is the opening's behind-subject variant here: the motion stage did not run). Same ledger mechanism as above; the opening has no ledger
      // type of its own (it is logged). Runs AFTER the shared validator, so every non-text element keeps exactly the decision it had before this phase.
      const ownedOverlays = kineticOwnedOverlays(broll.overlays);
      ledgerDropOwnedText(ledger, {items: ownedOverlays.dropped});
      if (ownedOverlays.dropped.length > 0) broll.overlays = ownedOverlays.kept;
      warnings.push(...ownedOverlays.warnings);
      const ownedOpening = kineticOwnedOpening({openingTreatment: openingSpec, behindSubjectTexts: finalized.behindSubjectTexts});
      if (ownedOpening.dropBehindSubjectTexts) {
        ledgerDropOwnedText(ledger, {behindSubjectTexts: finalized.behindSubjectTexts});
        finalized.behindSubjectTexts = [];
      }
      if (ownedOpening.dropOpening) openingSpec = null;
      warnings.push(...ownedOpening.warnings);
    }
    if (motion) {
      motion = {...motion, generatedGraphics: finalized.generatedGraphics};
    }
    if (input.strictAiDirection && motion) {
      // Second look, after the conflict validator: a graphic that survived the stage but not the plan, or a ledger that disagrees with the blueprint, is a failed run.
      const assessment = enforceStrictMotion(
        true,
        assessStrictMotion(motion, {
          optionalIds: input.strictOptionalGraphicIds,
          final: {generatedGraphicIds: new Set(finalized.generatedGraphics.map(graphic => graphic.id)), behindSubjectTexts: finalized.behindSubjectTexts},
          ledger,
        }),
        'conflict_validator',
      );
      warnings.push(...strictDegradedWarnings(assessment));
    }
    for (const decision of finalized.decisions) {
      if (decision.action !== 'keep') {
        warnings.push(`edit_conflict:${decision.id}:${decision.action}:${decision.reason ?? 'none'}`);
      }
    }
    dumpDirectorTrace('06-edit-ledger', ledger.toJSON());
    // One explicit outcome per planned cutaway (pipeline evidence, not rendered-frame evidence). Empty when the plan had none.
    const editOutcomes = summarizeEditOutcomes(ledger.entries(), {
      scheduling: flags.cutawayScheduling,
      parseRejections: broll.parseRejections,
      fallbackSubstitutions: broll.fallbackSubstitutions,
      directorFallbackReason: broll.directorFallbackReason,
    });
    dumpDirectorTrace('07-edit-outcomes', editOutcomes);

    // --- Stage D ------------------------------------------------------------
    const resolvedLanguage = resolveLanguageCode(
      input.languageCode,
      transcription.detectedLanguage,
    );

    // Dual-write of the shared design object (preferred key + legacy key, same object); nothing is written when there is no design.
    const designFields = designFieldsForBlueprint(finalized.design);
    if (designFields.warning) {
      warnings.push(designFields.warning);
    }
    // WP3C: when this job runs under a Gemini request cap, say how many attempts it used and whether it stopped (counts and stage labels only).
    const geminiBudget = currentGeminiBudget();
    if (geminiBudget) {
      const spend = geminiBudget.report();
      dumpDirectorTrace('09-gemini-budget', spend);
      warnings.push(`gemini_budget:${spend.attempted}/${spend.maxRequests}`);
      if (spend.stopped) {
        warnings.push(`gemini_budget_stopped:${spend.refused}_refused`);
      }
    }
    // WP3B (mvp profile only): record which supplied asset each placed creator item shows. Recording only: no selection, timing or pixel changes.
    if (mvpLike && userAssetIdByUrl) {
      const stamped = stampUserBrollIds({clips: broll.clips, overlays: broll.overlays, depthOverlays: broll.depthOverlays ?? [], idByUrl: userAssetIdByUrl});
      if (stamped.unmatched > 0) {
        warnings.push(`user_broll_id_unrecorded:${stamped.unmatched}`);
      }
    }
    // WP12A: one highlighter colour per polish explain edit: the karaoke highlight takes the accent of the same short-form look the plates are drawn in.
    if (polishPath && motion && !input.captionTemplate && !(input.userBrollUrls ?? []).some(url => url.trim())) {
      const lookTheme = (colorRoles ? motionThemeFromRoles(colorRoles.roles) : contentProfile?.theme) as Record<string, unknown> | undefined;
      const themeLook = pickShortFormLookId(lookTheme ?? {});
      // WP48: sales / edu / energetic content prefers CapCut-style lime over warm amber from the footage theme
      const biased = preferVideoEditLook(themeLook, contentProfile);
      const lookId = biased ?? themeLook;
      // WP13C: the look's TYPE contract replaces the neon-fill / glowing-pill treatment: ink fill (or ink on a marker bar for paper_lime) with a heavy dark stroke, no coloured glow.
      const type = LOOK_CAPTION_TYPE[lookId];
      broll.caption = {
        ...broll.caption,
        textColor: type.textColor,
        highlightColor: type.highlightColor,
        strokeColor: type.strokeColor,
        strokeWidthEm: type.strokeWidthEm,
        glow: type.glow,
        activeStyle: type.activeStyle,
        ...(type.activeInk ? {activeInk: type.activeInk} : {}),
      };
      warnings.push(`look:palette:${lookId}`, `look:caption_type:${lookId}`);
      if (biased) warnings.push(`look:palette_bias:video_edit_lime:${themeLook}->${lookId}`);
    }
    // WP31: the one switch that keeps glossy-pill karaoke off polish. The WP12A/13C block above only fires on explain edits with no creator B-roll and no caller template, so WP28 (labeled assets) shipped
    // the shine pill. This runs on EVERY polish edit: plate-style templates (moving-pill, box, grape, ...) become the bare `karaoke` type, the box colour is cleared and the look's stroke + soft-shadow
    // contract is written wherever the direction would otherwise draw the shine plate. Idempotent after the block above. Skipped for CaptionKit presets and designed caption style guides (their own look).
    if (polishPath && flags.bareCaptions && !(input.captionPreset || '').trim() && !captionGuide) {
      const bareTheme = (colorRoles ? motionThemeFromRoles(colorRoles.roles) : contentProfile?.theme) as Record<string, unknown> | undefined;
      const themeLook = pickShortFormLookId(bareTheme ?? {});
      const bareLook = preferVideoEditLook(themeLook, contentProfile) ?? themeLook;
      const bare = polishBareCaption(broll.caption, {lookId: bareLook, templateLocked: Boolean(input.captionTemplate)});
      broll.caption = bare.caption;
      warnings.push(...bare.warnings);
    }
    // WP34: the Metromedia ACCUMULATE caption grammar on top of the bare type: words build up with a blur-fade and the line hard-clears on the WP33 cut that starts the next group. Needs the VO cut plan; polish
    // only; CaptionKit presets, designed caption style guides and caller-named templates keep their own captions. Kill switch POLISH_ACCUMULATE_CAPTIONS=0.
    if (polishPath && flags.accumulateCaptions && voGrammar && !(input.captionPreset || '').trim() && !captionGuide && !input.captionTemplate) {
      const accumulate = polishAccumulateCaptions(broll.caption, {plan: voGrammar, words: captionWords, durationSec: timeline.outputDurationSec});
      broll.caption = accumulate.caption;
      warnings.push(...accumulate.warnings);
    }
    // WP38: CLASSIC talking-head polish (neither the faceless lane nor the explainer skill on) keeps the face primary and borrows the Skill A tools: the cut plan, the accumulate captions and the impact FX above (each on its
    // own flag) plus tighter editorial stills below. The one caption change: the accumulate line moves to the face-safe band (y ~58 %). POLISH_TH_SKILL_A_TOOLS=0 = the pre-WP38 polish. Faceless / explainer never read this.
    const thSkillA = resolveTalkingHeadSkillA({polish: Boolean(polishPath), skillAToolsEnabled: flags.thSkillATools, faceless: flags.facelessDoc, explainer: flags.explainerSkill});
    if (thSkillA) {
      const faceSafe = talkingHeadCaption(broll.caption);
      broll.caption = faceSafe.caption;
      warnings.push(...faceSafe.warnings);
    }
    // WP35: the Metromedia impact FX (polish only, POLISH_IMPACT_FX; needs the WP33 plan for the cuts / holds): hook / reveal flash, name saturation pop, money punch-in, emotional B&W spans. Pure plan; the renderer paints it.
    const impactFx = polishPath && flags.impactFx && voGrammar ? planImpactFx({words: captionWords, plan: voGrammar, durationSec: timeline.outputDurationSec}) : null;
    // The overexposure flash is designed to land ON a hard cut and hide it. Kinetic V2 does not render the grammar cuts, so under it a flash is only an isolated white frame at an arbitrary moment
    // (it read as a rendering glitch at 0.07 s): the Kinetic edit carries no flash. Black-and-white spans are narrative-gated in planBwSpansWithReasons; saturation pops and punch-ins are unchanged.
    if (impactFx && kineticEngineSpec && impactFx.fx.flashes.length > 0) {
      impactFx.warnings.push(`polish_impact:flash_dropped:kinetic_v2:${impactFx.fx.flashes.length}`);
      impactFx.fx.flashes = [];
      impactFx.stats.flashes = 0;
    }
    if (impactFx) warnings.push(...impactFx.warnings);
    // WP13B: grade-flip face beats survive only where the talking head is what is on screen (no cutaway, split, overlay cover, media container or full / split plate over them).
    const gradeBeats = polishPath
      ? (broll.gradeBeats ?? [])
          .filter(beat => ![
            ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
            ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
            ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
            ...(motion?.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
          ].some(other => beat.start < other.end && beat.end > other.start))
          .map(beat => ({startSec: beat.start, endSec: beat.end}))
      : [];
    // WP15: contextual KLIPY GIF/sticker overlays on polish (context phrases from speech, not bare stock keywords).
    let imageRunCuts: number[] = []; // WP22: visual changes inside the image runs (mid-run pops of a long logo cloud get a transition)
    let editorialRunWindows: Array<{start: number; end: number}> = []; // WP30: published editorial still runs (anchors for the WP16 transition density)
    const templateStillUrls: string[] = []; // WP48: https stills for motion-template personalization
    // 2026-11-26: B-roll asks chosen from the MEANING of the transcript (stages/broll/brollOpportunities.ts), not keywords. The re-analysis after the creator
    // answered reuses the asks they saw (bindings match by slot id); a failed / unavailable detector leaves aiSlots undefined = the keyword asks exactly as before.
    let aiSlots: Array<Omit<LabeledAssetSlot, 'status'>> | undefined;
    let brollOpportunities: BrollOpportunity[] | undefined;
    if (polishPath && kineticEngineSpec && flags.brollOpportunitiesAi) {
      const prior = input.priorAssetBrief;
      if (prior && Array.isArray(prior.slots)) {
        aiSlots = prior.slots.map(({status: _status, userAssetId: _asset, ...slot}) => slot);
        warnings.push(`broll_opportunities:reused_prior_brief:${aiSlots.length}`);
      } else {
        const mark = Date.now();
        let call: DirectorCall | null = null;
        try { call = await geminiDirectorCall(BROLL_DETECTOR_LABEL); } catch { call = null; }
        const detection = await detectBrollOpportunities({words: captionWords, durationSec: timeline.outputDurationSec, call, density: true}); // Kinetic: many asks, each upload changes the frame palette
        timings.brollOpportunities = Date.now() - mark;
        warnings.push(...detection.warnings);
        if (detection.source === 'ai') {
          aiSlots = detection.slots;
          brollOpportunities = detection.opportunities;
          dumpDirectorTrace('10-broll-opportunities', detection.opportunities);
        }
      }
    }
    // 2026-12-07 (experimental, POLISH_LAYERED_EXPLAINER_ASSETS default off): a Subject Stage job asks for a LARGE, transcript-grounded asset collection before the composition is
    // planned (stages/subjectStage/layeredAssetRequests.ts). Same brief, same app upload / skip screen, same bindings; only the slots differ. No model call.
    const layeredAsks = polishPath && flags.layeredExplainerAssets && pipelineOwns(editingPipeline, 'subject_stage')
      ? layeredExplainerAssetBrief({words: captionWords, outputDurationSec: timeline.outputDurationSec, ...(input.priorAssetBrief ? {prior: input.priorAssetBrief} : {})})
      : undefined;
    if (layeredAsks) warnings.push(`asset_brief:layered_explainer:${layeredAsks.plan.totalAssets}:target_${layeredAsks.plan.target.min}-${layeredAsks.plan.target.max}`);
    let assetBrief = layeredAsks
      ? layeredAsks.brief
      : polishPath
      ? buildLabeledAssetBrief({
          words: captionWords,
          outputDurationSec: timeline.outputDurationSec,
          ...(kineticEngineSpec ? {kinetic: true} : {}), // Kinetic: concrete B-roll asks on the cleaned timeline (stages/broll/labeledAssetBrief.ts kineticBrollSlots)
          ...(aiSlots ? {aiSlots} : {}),
        })
      : undefined;
    if (polishPath) {
      const klipy = await planKlipyOverlays({
        words: captionWords,
        outputDurationSec: timeline.outputDurationSec,
        contentType: contentProfile?.contentType,
        existingOverlays: broll.overlays,
        blockedRanges: [
          ...(motion?.generatedGraphics ?? [])
            .filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen')
            .map(graphic => ({start: graphic.start, end: graphic.end})),
        ],
        customerId: input.userId,
      });
      warnings.push(...klipy.warnings);
      if (klipy.overlays.length > 0) {
        broll.overlays = [...broll.overlays, ...klipy.overlays];
      }
      if (assetBrief && assetBrief.slots.length > 0) {
        const bindings = input.labeledAssetBindings ?? [];
        if (bindings.length > 0) {
          // userAssetIdByUrl is set on mvp/polish after describeUserBrollAssets.
          assetBrief = applyLabeledAssetBindings(
            assetBrief,
            bindings,
            userAssetIdByUrl,
          );
          const bound = assetBrief.slots.filter(slot => slot.status === 'uploaded').length;
          warnings.push(`asset_brief:bound:${bound}`);
        }
        warnings.push(`asset_brief:slots:${assetBrief.slots.length}`);
        dumpDirectorTrace('10-asset-brief', assetBrief);
      } else {
        assetBrief = undefined;
      }
    }
    // WP18: the bound labeled assets (the mobile upload loop) become overlays: logos / people / screenshots / products as pips and cards, nearby stills as one image run. Unresolved or skipped slots place nothing.
    if (polishPath && assetBrief && userAssetIdByUrl && assetBrief.slots.some(slot => slot.status === 'uploaded')) {
      const urlById = new Map([...userAssetIdByUrl].map(([url, id]) => [id, {url, mediaKind: mediaKindOfUrl(url), ...(solidUserUrls.has(url) ? {solidLike: true} : {}), ...(userAssetSize.get(url) ?? {})}] as const));
      const placement = planLabeledAssetPlacements({
        brief: assetBrief,
        assets: urlById,
        outputDurationSec: timeline.outputDurationSec,
        blockedRanges: [
          ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
          ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
          ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
          ...(motion?.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
        ],
        ...(kineticEngineSpec ? {fullFrameBrollStills: true} : {}), // Kinetic: a creator B-roll still is a full-frame cutaway (its window gets simple captions)
      });
      let placedOverlays = placement.overlays;
      imageRunCuts = placement.runs.filter(run => run.mode === 'logo_cloud').flatMap(run => run.cutAts);
      // WP18B: each cluster is published as a real ImageRun graphic and replaces the slideshow overlay that stands in for it; a run that cannot be published keeps its slideshow (never a double cover, never a crash).
      if (placement.runs.length > 0) {
        let fallback = placement.runs.length;
        if (motion) {
          try {
            const {published} = await publishImageRuns(placement.runs, {upload: input.motionWorkerOptions?.upload, captionBottomFrac: broll.caption.bottomFrac ?? undefined});
            if (published.length > 0) {
              const replaced = new Set(published.map(item => item.overlayIntent));
              placedOverlays = placedOverlays.filter(overlay => !replaced.has(overlay.intent ?? ''));
              motion = {...motion, generatedGraphics: [...motion.generatedGraphics, ...published.map(item => item.graphic)].sort((a, b) => a.start - b.start)};
              warnings.push(`polish_assets:imagerun_published:${published.length}`);
            }
            fallback = placement.runs.length - published.length;
          } catch (error) {
            log.warn({error}, 'image run publish failed; keeping the slideshow overlays');
          }
        }
        if (fallback > 0) warnings.push(`polish_assets:imagerun_fallback:${fallback}`);
      }
      if (placedOverlays.length > 0) broll.overlays = [...broll.overlays, ...placedOverlays];
      warnings.push(...labeledAssetWarnings(placement));
      // 2026-11-26: a photo backdrop sits BEHIND the presenter: the Kinetic person matte is drawn over its whole window (else it is a plain uncropped cutaway).
      const backdrops = placedOverlays.filter(overlay => overlay.backdrop).map(overlay => ({start: overlay.start, end: overlay.end}));
      if (backdrops.length > 0 && kineticEngineForeground) {
        kineticEngineForeground = {...kineticEngineForeground, spans: mergeSpans([...kineticEngineForeground.spans, ...backdrops])};
        warnings.push(`polish_assets:backdrop_behind_presenter:${backdrops.length}`);
      } else if (backdrops.length > 0) {
        warnings.push(`polish_assets:backdrop_no_matte:${backdrops.length}`);
      }
    }
    // WP36: FACELESS DOCUMENTARY LANE (opt-in, POLISH_FACELESS_DOC=1; default off, so talking-head polish is unchanged): the talking head is not the world. One literal stock still per WP33 cut-plan shot
    // (hard cuts, push-in, ~15 % framed fly-out cards) covers ~100 % of the runtime; chapter cards stay on their own span. It REPLACES the WP30 montage (below), runs after the WP33 plan (the clock) and before
    // the WP34 captions / WP35 FX paint over it (those are planned from the same cut plan). A run that cannot be published places nothing (the talking head would show there; the coverage warning says so).
    const facelessDoc = Boolean(polishPath && flags.facelessDoc && voGrammar && motion && stockConfigured());
    if (polishPath && flags.facelessDoc && !facelessDoc) warnings.push(`polish_pace:faceless_skipped:${!voGrammar ? 'no_cut_plan' : !motion ? 'no_motion' : 'no_stock'}`);
    // WP40/44: polish skill lane. Priority faceless (A) > newsroom_mg (D) > explainer (B) > default. WP42 mounts Skill B into ShortVideo; WP44 plans Skill D + content-aware editPalette.
    let explainerMount: ExplainerMountPlan | null = null;
    let newsroomLayoutTrack: Array<{start: number; end: number; layout: 'newsroom_gfx' | 'newsroom_card' | 'newsroom_host' | 'newsroom_expert'}> | null = null;
    let editPalette: EditPalette | null = null;
    const polishSkill = resolvePolishSkill({
      faceless: Boolean(polishPath && flags.facelessDoc),
      explainer: Boolean(polishPath && flags.explainerSkill),
      newsroom: Boolean(polishPath && flags.newsroomMg),
    });
    warnings.push(...polishSkill.warnings);
    if (polishSkill.skill === 'newsroom_mg') {
      const pacing = planNewsroomMgPacing({durationSec: timeline.outputDurationSec, words: captionWords});
      warnings.push(...pacing.warnings);
      newsroomLayoutTrack = pacing.segments.map(s => ({start: s.start, end: s.end, layout: s.layout}));
      {
        const directed = directEditColors({skill: 'newsroom_mg', words: captionWords});
        editPalette = directed.palette;
        warnings.push(`polish_palette:${editPalette.id}:${editPalette.accent}`, directed.warning);
      }
      // Captions: Skill D uses thin white chunk-swap at y~74% without stroke (reuse chunk_swap; stroke off via caption direction when no preset)
      if (!(input.captionPreset || '').trim() && !captionGuide && !input.captionTemplate) {
        const explainerCaptions = polishExplainerCaptions(broll.caption, {
          layoutTrack: pacing.segments.map(s => ({
            start: s.start,
            end: s.end,
            layout: s.layout === 'newsroom_host' ? 'explainer_a' : 'explainer_c',
          })),
        });
        // Newsroom captions: no thick stroke (grammar: stroke none)
        broll.caption = {
          ...explainerCaptions.caption,
          strokeWidthEm: 0,
          strokeColor: undefined,
          yTrack: explainerCaptions.caption.yTrack?.map(row => ({...row, yFrac: 0.74})) ?? [{start: 0, end: timeline.outputDurationSec, yFrac: 0.74}],
        };
        warnings.push(...explainerCaptions.warnings);
        warnings.push('polish_newsroom_captions:chunk_swap_thin');
      }
    }
    if (polishSkill.skill === 'explainer') {
      const pacing = planExplainerPacing({durationSec: timeline.outputDurationSec, words: captionWords});
      warnings.push(...pacing.warnings);
      // WP41: claim -> visual (a number / name / amount gets a visual within 0.5 s: a B / C / D segment already on screen or a short article beat) + the Skill B chunk-swap captions, y by the resulting layout
      // track. Replaces the accumulate captions (Skill A's grammar) for this edit; CaptionKit presets, designed caption style guides and caller-named templates keep their own captions. Plan + direction only.
      const claimPlan = planClaimVisuals({segments: pacing.segments, words: captionWords});
      warnings.push(...claimPlan.warnings);
      // WP37: noun-locked stock queries for the claim beats (a number / amount / name gets a picture of the noun, never a loose scene); planned + reported only, like the beats themselves
      warnings.push(...claimBeatQueries(claimPlan, captionWords).warnings);
      if (!(input.captionPreset || '').trim() && !captionGuide && !input.captionTemplate) {
        const explainerCaptions = polishExplainerCaptions(broll.caption, {layoutTrack: claimPlan.layoutTrack});
        broll.caption = explainerCaptions.caption;
        warnings.push(...explainerCaptions.warnings);
      }
      // WP42: MOUNT. The layout track + claim beats go into the blueprint; the B / C / D media is placed best-effort (noun-locked stock stills, else a text plate) as `cutaway` overlays tagged `intent: explainer_*`.
      // A clip too short for any B / C / D span keeps the classic polish picture (nothing mounted).
      const mount = planExplainerMount({claimPlan, words: captionWords, durationSec: timeline.outputDurationSec});
      if (mount.layoutTrack.some(span => span.layout !== 'explainer_a')) {
        explainerMount = mount;
        warnings.push(...mount.warnings);
        const media = await placeExplainerMedia({
          slots: mount.slots,
          resolver: stockConfigured() ? explainerStockResolver(findPhotoAsset) : null,
        });
        broll.overlays = [...broll.overlays, ...media.overlays];
        warnings.push(...media.warnings);
      } else {
        warnings.push('polish_explainer_mounted:skipped:no_layouts');
      }
      // WP44 / WP56: Color Director — editorial paper default; finance/news may pick signal red
      {
        const directed = directEditColors({skill: 'explainer', words: captionWords, videoEdit: true});
        editPalette = directed.palette;
        warnings.push(`polish_palette:${editPalette.id}:${editPalette.accent}`, directed.warning);
      }
    }
    // WP48 / WP56: default / faceless polish via Color Director (paper editorial; no neon lime video_edit_force)
    if (polishPath && !editPalette) {
      const videoEditForce =
        Boolean(contentProfile) &&
        (['sales_pitch', 'educational_tips', 'tutorial', 'announcement'].includes(contentProfile!.contentType) ||
          ['bold_energetic', 'tech_sharp', 'clean_light'].includes(contentProfile!.mood));
      const directed = directEditColors({
        skill: polishSkill.skill === 'faceless' ? 'faceless' : 'default',
        words: captionWords,
        videoEdit: true,
        // WP56: force preferred = editorial_paper / clean_mono, never neon lime
        ...(videoEditForce ? {forcePreferred: true} : {}),
      });
      editPalette = directed.palette;
      warnings.push(`polish_palette:${editPalette.id}:${editPalette.accent}${videoEditForce ? ':video_edit_force' : ''}`, directed.warning);
    }
    if (facelessDoc && voGrammar && motion) {
      try {
        // portrait photos: ~85 % of the shots are full-bleed in the 9:16 frame (the framed cards cover-crop a portrait photo too)
        const lane = await planFacelessDocLane({
          plan: voGrammar,
          words: captionWords,
          durationSec: timeline.outputDurationSec,
          blockedRanges: [
            ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
            ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
            ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
            ...(motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
          ],
          // WP37: the photo's alt / tags / page slug travel with it so the noun-lock judge can refuse a still that is not a picture of the spoken noun
          resolver: async (query, options) => {
            const asset = await findPhotoAsset(query, {excludeKeys: options.excludeKeys, orientation: 'portrait'});
            return asset ? {assetUrl: asset.assetUrl, provider: asset.provider, providerId: asset.providerId, alt: asset.alt, tags: asset.tags, pageUrl: asset.pageUrl} : null;
          },
        });
        warnings.push(...lane.warnings);
        if (lane.runs.length > 0) {
          const {published, failed} = await publishImageRuns(lane.runs, {upload: input.motionWorkerOptions?.upload, captionBottomFrac: broll.caption.bottomFrac ?? undefined, idPrefix: 'faceless_run'});
          if (published.length > 0) {
            motion = {...motion, generatedGraphics: [...motion.generatedGraphics, ...published.map(item => item.graphic)].sort((a, b) => a.start - b.start)};
            editorialRunWindows = editorialRunRanges(published.map(item => item.run));
            for (const item of published) for (const still of item.run.items) if (/^https:\/\//i.test(still.src)) templateStillUrls.push(still.src);
            warnings.push(`polish_assets:faceless_published:${published.length}`);
          }
          if (failed.length > 0) warnings.push(`polish_assets:faceless_publish_failed:${failed.length}`);
        }
      } catch (error) {
        log.warn({error}, 'faceless documentary lane failed; continuing without it');
        warnings.push('polish_assets:faceless_failed');
      }
    }
    // WP30: when the labeled runs did not fill the open (or there are none), run editorial STOCK STILLS (Pexels / Pixabay photos that show the spoken claim) as an ImageRun with still_push_in / card_tilt_in / orbit_drift.
    // Published through the same ImageRun path; a miss or failure places nothing (never a solid, never a crash). The WP16 density below anchors on the run boundaries.
    let thStillCount = 0;
    let thStillSec = 0;
    if (polishPath && motion && !facelessDoc && flags.editorialStills && stockConfigured()) {
      try {
        const stillBlocked = [
          ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
          ...broll.overlays
            .filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway' || (overlay.provider !== 'klipy' && (overlay.layout === 'card' || overlay.layout === 'pip' || overlay.layout === 'sticker')))
            .map(overlay => ({start: overlay.start, end: overlay.end})),
          ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
          ...(motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
          // WP42: a mounted explainer edit owns the whole picture (its layout track tiles the runtime): no editorial still run is planned over it
          ...(explainerMount ? [{start: 0, end: timeline.outputDurationSec}] : []),
        ];
        const montage = await planEditorialStillMontage({
          words: captionWords,
          outputDurationSec: timeline.outputDurationSec,
          // WP38: tighter caps so the face stays primary (classic talking-head polish only); the full-frame beats already on screen come out of the same budget
          ...(thSkillA ? talkingHeadStillOptions(timeline.outputDurationSec, coveredFraction(0, timeline.outputDurationSec, stillBlocked) * timeline.outputDurationSec) : {}),
          blockedRanges: stillBlocked,
          // WP37: the photo's alt / tags / page slug travel with it so the noun-lock judge can refuse a still that is not a picture of the spoken noun
          resolver: async (query, options) => {
            const asset = await findPhotoAsset(query, {excludeKeys: options.excludeKeys, orientation: 'landscape'});
            return asset ? {assetUrl: asset.assetUrl, provider: asset.provider, providerId: asset.providerId, alt: asset.alt, tags: asset.tags, pageUrl: asset.pageUrl} : null;
          },
        });
        warnings.push(...montage.warnings);
        if (montage.runs.length > 0) {
          const {published, failed} = await publishImageRuns(montage.runs, {upload: input.motionWorkerOptions?.upload, captionBottomFrac: broll.caption.bottomFrac ?? undefined, idPrefix: 'editorial_run'});
          if (published.length > 0) {
            motion = {...motion, generatedGraphics: [...motion.generatedGraphics, ...published.map(item => item.graphic)].sort((a, b) => a.start - b.start)};
            editorialRunWindows = editorialRunRanges(published.map(item => item.run));
            for (const item of published) for (const still of item.run.items) if (/^https:\/\//i.test(still.src)) templateStillUrls.push(still.src);
            warnings.push(`polish_assets:editorial_published:${published.length}`);
            thStillCount = published.reduce((sum, item) => sum + item.run.items.length, 0);
            thStillSec = editorialRunWindows.reduce((sum, range) => sum + Math.max(0, range.end - range.start), 0);
          }
          if (failed.length > 0) warnings.push(`polish_assets:editorial_publish_failed:${failed.length}`);
        }
      } catch (error) {
        log.warn({error}, 'editorial still montage failed; continuing without it');
        warnings.push('polish_assets:editorial_failed');
      }
    }
    // WP38: the honest summary of what the Skill A tools did on this talking-head edit (a tool that did not fire says so; nothing here changes the edit)
    if (thSkillA) {
      warnings.push(...talkingHeadSkillAWarnings({
        cutPlanned: Boolean(voGrammar),
        cuts: voGrammar?.cuts.length ?? 0,
        chapterCards: voGrammar?.chapterCards.length ?? 0,
        accumulate: broll.caption.mode === 'word_by_word_accumulate',
        fx: impactFx ? {flashes: impactFx.fx.flashes.length, satPops: impactFx.fx.satPops.length, punchIns: impactFx.fx.punchIns.length, bwSpans: impactFx.fx.bwSpans.length} : null,
        stills: thStillCount,
        stillSec: thStillSec,
        durationSec: timeline.outputDurationSec,
      }));
    }
    // WP20: filler clip lane: 1-3 s cutaways of the creator's own videos (labeled broll_clip uploads first, other supplied videos second) in engagement windows no strong beat covers, with one centred word at most.
    if (polishPath && userAssetIdByUrl && userAssetIdByUrl.size > 0) {
      const boundVideoIds = new Set((assetBrief?.slots ?? []).filter(slot => slot.status === 'uploaded' && slot.kind === 'broll_clip' && slot.userAssetId).map(slot => slot.userAssetId!));
      const usedUrls = new Set([...broll.overlays.map(overlay => overlay.assetUrl), ...broll.clips.map(clip => clip.assetUrl)]);
      const videos = [...userAssetIdByUrl].map(([url, id]) => ({url, userAssetId: id, mediaKind: mediaKindOfUrl(url)})).filter(item => item.mediaKind === 'video');
      // every creator asset is used ONCE (2026-11-26: a bound clip was placed for its ask and again as a filler cutaway)
      const sources = [...videos.filter(item => boundVideoIds.has(item.userAssetId) && !usedUrls.has(item.url)), ...videos.filter(item => !boundVideoIds.has(item.userAssetId) && !usedUrls.has(item.url))];
      const fullScreen = [
        ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
        ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
        ...(motion?.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
        ...broll.overlays.filter(overlay => overlay.layout === 'cutaway' || overlay.layout === 'split' || overlay.layout === 'composite').map(overlay => ({start: overlay.start, end: overlay.end})),
      ];
      const filler = planFillerClipLane({
        sources,
        outputDurationSec: timeline.outputDurationSec,
        coveredStarts: [
          ...fullScreen.map(range => range.start),
          ...broll.overlays.filter(overlay => overlay.layout !== 'chip' && overlay.layout !== 'banner').map(overlay => overlay.start),
        ],
        blockedRanges: fullScreen,
        overlayRanges: broll.overlays.map(overlay => ({start: overlay.start, end: overlay.end})),
        pipBlockedRanges: broll.overlays.filter(overlay => overlay.layout === 'pip' || overlay.layout === 'card' || overlay.layout === 'sticker').map(overlay => ({start: overlay.start, end: overlay.end})),
        words: captionWords,
      });
      if (filler.overlays.length > 0) {
        broll.overlays = [...broll.overlays, ...filler.overlays];
        // Phase 5.12 (G0): the filler clip (a picture) is kept, its centred word is not while the kinetic engine owns the screen's text (the same rule as kineticOwnedText above)
        if (filler.motionGraphics.length > 0 && kineticEngineSpec) warnings.push(`kinetic_engine:filler_words_removed:${filler.motionGraphics.length}`);
        else if (filler.motionGraphics.length > 0) broll.motionGraphics = [...(broll.motionGraphics ?? []), ...filler.motionGraphics];
        warnings.push(...fillerWarnings(filler));
      }
    }
    // WP19: a text-plate-only open is flagged when the creator's labeled uploads or KLIPY stickers could cover that window (soft pressure; nothing is removed).
    if (polishPath && motion) {
      const compositionById = new Map((motion.worker?.provenance ?? []).map(item => [item.id, item.compositionId ?? '']));
      const mediaBeats = broll.overlays.filter(overlay => (overlay.provider === 'user' || overlay.provider === 'klipy') && overlay.mediaKind !== 'text').map(overlay => ({start: overlay.start, end: overlay.end}));
      const windows = textOnlyOpensWithMediaAvailable({
        graphics: motion.generatedGraphics.map(graphic => ({start: graphic.start, end: graphic.end, mode: graphic.placement.mode, compositionId: compositionById.get(graphic.id)})),
        mediaBeats,
        mediaUnder: [...broll.clips, ...(broll.mediaContainers ?? []), ...broll.overlays.filter(overlay => overlay.layout === 'cutaway' || overlay.layout === 'split' || overlay.layout === 'composite')].map(item => ({start: item.start, end: item.end})),
      });
      warnings.push(...preferMediaWarnings(windows));
    }
    // WP16: transition DENSITY on polish: a floor of procedural transitions (about one per 3.5 s), rotated, spaced, anchored on labeled-asset slot boundaries first, then media cuts, then sentence starts.
    if (polishPath) {
      const flashCardEnds = (motion?.worker?.provenance ?? []).filter(item => item.compositionId === 'FlashCard').flatMap(item => motion?.generatedGraphics.filter(graphic => graphic.id === item.id).map(graphic => graphic.end) ?? []);
      const chapterCardStarts = voGrammar
        ? (motion?.worker?.provenance ?? []).filter(item => item.compositionId === 'FlashCard').flatMap(item => motion?.generatedGraphics.filter(graphic => graphic.id === item.id).map(graphic => graphic.start) ?? []).filter(start => voGrammar.chapterCards.some(card => Math.abs(card.at - start) < 0.3))
        : [];
      const density = ensurePolishTransitionDensity({
        durationSec: timeline.outputDurationSec,
        existing: (broll.transitions ?? []).map(transition => ({at: transition.at, keyword: transition.keyword})),
        sentenceStarts: sentenceStartsOf(captionWords),
        cutTimes: [
          ...broll.clips.map(clip => clip.start),
          ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => overlay.start),
          ...(broll.mediaContainers ?? []).map(item => item.start),
          // WP17: the END of a flash card is a cut: the next world needs a whip / hard cut right after it, so it is a preferred anchor when the density floor still wants transitions
          ...(motion?.worker?.provenance ?? []).filter(item => item.compositionId === 'FlashCard').flatMap(item => motion?.generatedGraphics.filter(graphic => graphic.id === item.id).map(graphic => graphic.end) ?? []),
        ],
        assetSlotWindows: (assetBrief?.slots ?? []).map(slot => ({start: slot.startSec, end: slot.endSec})).concat(editorialRunWindows),
        // WP22: a flash card is always followed by a cut; a long logo cloud pops mid-run (both get a transition). WP30: a whip lands where each editorial still run starts.
        forcedCuts: [...flashCardEnds, ...imageRunCuts].concat(editorialRunWindows.map(window => window.start).filter(start => start >= 0.5)).concat(chapterCardStarts), // WP33: a PLACED chapter card's start is a cut (its end is already a flashCardEnds cut)
        ...(voGrammar ? {voCutTimes: voGrammar.cuts, preferHardCut: true} : {}), // WP33: the grammar's cut times are preferred anchors; the picker leans to hard cuts
        avoidWindows: zoomTriggers.map(zoom => ({start: zoom.start, end: zoom.end})),
        // Post-integration fix: when Kinetic V2 owns the typography, a transition must mark a real picture change. No pace floor (target 0): only the forced cuts above
        // (flash-card ends, image runs, chapter cards) are added, never a flash on a bare sentence start or a gap fill in an uncut take (2.mp4: 17 flashes, no cut).
        ...(kineticEngineSpec ? {target: 0} : {}),
      });
      if (kineticEngineSpec) warnings.push('kinetic_engine:transitions:picture_changes_only');
      if (density.added.length > 0) {
        broll.transitions = [...(broll.transitions ?? []), ...density.added.map((item, index) => densityTransitionClip(item, (broll.transitions ?? []).length + index))].sort((a, b) => a.at - b.at);
        warnings.push(`polish_pace:transitions:${density.added.length}`);
      }
    }
    // WP42: Skill B changes layouts with HARD cuts only. A mounted explainer edit carries no soft TransitionClip (no whip / blend / smash on a layout edge, none mid-span either), so ShortVideo's TransitionTrack stays empty.
    if (explainerMount) {
      const cleared = (broll.transitions ?? []).length;
      broll.transitions = [];
      warnings.push(`polish_explainer_mounted:transitions_cleared:${cleared}`);
    }
    // WP53: VISUAL BACKENDS inside the existing toolkits (opt-in POLISH_RISO_TEMPLATES / POLISH_COLLAGE_BROLL / POLISH_ANIDOODLE; all default off = nothing below runs). NOT a skill lane and not a new toolkit id: riso / collage / anidoodle
    // are HOW a counter / emphasis / kinetic_text / cutaway beat is drawn. Planned BEFORE the WP45 templates so the published spans become blocked ranges for CLIP_01..26. Analyze never renders (riso reads its cache, collage stays deferred,
    // anidoodle skips when unconfigured); a failure places nothing. Silent; a published frame-owning beat mutes the captions.
    let visualBackendMute: MuteRange[] = [];
    const visualBackendFlags = {riso: flags.risoTemplates, collage: flags.collageBroll, anidoodle: flags.anidoodle};
    if (polishPath && (visualBackendFlags.riso || visualBackendFlags.collage || visualBackendFlags.anidoodle)) {
      if (!motion) {
        warnings.push('visual_backend:skipped:no_motion');
      } else {
        try {
          const vbHookBlocked = broll.hookTitle && broll.hookDurationSec > 0 ? [{start: broll.hookStartSec ?? 0, end: (broll.hookStartSec ?? 0) + broll.hookDurationSec}] : [];
          const vbInk =
            editPalette && (editPalette.groundStyle === 'paper_dot' || /^#fff/i.test(editPalette.ground))
              ? editPalette.inkOnAccent
              : editPalette?.text;
          const visualBackend = await runVisualBackendStage({
            polishSkill: polishSkill.skill,
            words: captionWords,
            durationSec: timeline.outputDurationSec,
            flags: visualBackendFlags,
            accent: editPalette?.accent,
            ground: editPalette?.ground,
            ink: vbInk,
            risoRoot: env.EIAN_RISO_ROOT,
            anidoodleRoot: env.ANIDOODLE_ENGINE_ROOT,
            blockedRanges: [
              ...vbHookBlocked,
              ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
              ...(motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
              ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
              ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
              ...(explainerMount ? explainerMount.layoutTrack.filter(span => span.layout !== 'explainer_a').map(span => ({start: span.start, end: span.end})) : []),
              ...(newsroomLayoutTrack ? newsroomLayoutTrack.filter(span => span.layout !== 'newsroom_host').map(span => ({start: span.start, end: span.end})) : []),
            ],
            publish: {upload: input.motionWorkerOptions?.upload, captionBottomFrac: broll.caption.bottomFrac ?? undefined},
          });
          warnings.push(...visualBackend.warnings);
          if (visualBackend.graphics.length > 0) {
            motion = {...motion, generatedGraphics: [...motion.generatedGraphics, ...visualBackend.graphics].sort((a, b) => a.start - b.start)};
            visualBackendMute = visualBackend.muteRanges;
            // craft: a number the riso beat shows is never also a count / pop emphasis
            const covered = dropEmphasisCoveredByVisualBackend(broll.semanticEmphasis ?? [], visualBackend.beats.filter(beat => visualBackend.plannedRanges.some(range => range.start === beat.start)));
            if (covered.warnings.length > 0) {
              broll.semanticEmphasis = covered.kept;
              warnings.push(...covered.warnings);
            }
          }
        } catch (error) {
          log.warn({error}, 'visual backends failed; continuing without them');
          warnings.push('visual_backend:failed');
        }
      }
    }
    // WP54: NATIVE CRAFT TEMPLATES clip_35..44 (kinetic type / logo reveal / mesh ground / GATED product templates). Same single flag as WP45 (POLISH_MOTION_TEMPLATES=1; default off = nothing below runs). Not a skill lane and not a
    // toolkit id: sentence cues pick the move, the product gate keeps device / cursor / price templates at ZERO unless the profile is product / sales AND screenshots or a spoken price exist. Runs after the visual backends and BEFORE
    // the WP45 templates so its published full-screen spans block clip_23 and friends. Silent; only PUBLISHED frame-owning beats mute the captions. A failure places nothing.
    let craftTemplateMute: MuteRange[] = [];
    // WP55 phase 2: the person foreground the host draws above the kinetic type (set only when a hero beat really got a matte)
    let kineticForeground: KineticForeground | undefined;
    if (polishPath && flags.motionTemplates && motion) {
      try {
        const slotUrls = (kinds: string[], also: (slot: NonNullable<typeof assetBrief>['slots'][number]) => boolean = () => true) =>
          (assetBrief?.slots ?? [])
            .filter(slot => slot.status === 'uploaded' && kinds.includes(slot.kind) && slot.userAssetId && also(slot))
            .flatMap(slot => [...(userAssetIdByUrl ?? new Map<string, string>())].filter(([, id]) => id === slot.userAssetId).map(([url]) => url))
            .filter(url => /^https:\/\//i.test(url));
        const craftInk =
          editPalette && (editPalette.groundStyle === 'paper_dot' || /^#fff/i.test(editPalette.ground))
            ? editPalette.inkOnAccent
            : editPalette?.text;
        const craftHookBlocked = broll.hookTitle && broll.hookDurationSec > 0 ? [{start: broll.hookStartSec ?? 0, end: (broll.hookStartSec ?? 0) + broll.hookDurationSec}] : [];
        const fullScreenNow = (motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen').length;
        // WP55 phase 2: REAL kinetic-type inputs. Brand / social data are creator-provided only (explicit brandName, uploaded logo slot label, uploaded stills labelled as the creator's own posts); the subject comes
        // from the measured occupancy box and, only when a hero beat would use it, a range-limited person matte (existing keyed cutout reused first). Every gap is reported, none is invented.
        const kineticBrandName = brandNameFor(input.brandName, assetBrief?.slots ?? []);
        const kineticSocialUrls = [...new Set(slotUrls(['screenshot', 'other'], slot => isSocialSlot(slot)))];
        const kineticSkill = mapPolishSkillToMotionTemplateSkill(polishSkill.skill);
        // WP56: only mark owned when the Director returned ≥1 candidate. Empty [] used to set owned:true and blocked all kinetic type.
        const kineticDirected =
          broll.kineticTypeDirected && broll.kineticTypeDirected.length > 0
            ? {candidates: broll.kineticTypeDirected, owned: true}
            : broll.kineticTypeDirected
              ? {candidates: broll.kineticTypeDirected, owned: false}
              : undefined;
        const kineticBlocked = [
          ...craftHookBlocked,
          ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
          ...(motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
          ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
          ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
          ...(explainerMount ? explainerMount.layoutTrack.filter(span => span.layout !== 'explainer_a').map(span => ({start: span.start, end: span.end})) : []),
          ...(newsroomLayoutTrack ? newsroomLayoutTrack.filter(span => span.layout !== 'newsroom_host').map(span => ({start: span.start, end: span.end})) : []),
        ];
        const kineticYield = kineticInputsUnderStage(Boolean(subjectStagePayload), {kineticLed: flags.kineticLed, segmentationConfigured: subjectMatteConfigured(), cutout: resolvedCutout}); // Subject Stage ON: kinetic-led off, no matte, no cutout to reuse
        const kineticLedStyle = kineticYield.kineticLed; // read once: the matte pre-plan below and the real craft plan must use the SAME planner settings
        // 20 s of matted footage (CPU / unknown device), 45 s on an explicit mps / cuda device, minus what the Director's elements already used
        const kineticMatteBudgetSec = Math.max(0, matteBudgetSecForDevice(env.RVM_DEVICE) - personMatteSec);
        const kineticSubject = await resolveKineticSubject({
          planInput: {
            kineticLed: kineticLedStyle,
            matteBudgetSec: kineticMatteBudgetSec,
            skill: kineticSkill,
            durationSec: timeline.outputDurationSec,
            words: captionWords,
            contentType: contentProfile?.contentType ?? null,
            logoSrc: slotUrls(['logo'])[0],
            brandName: kineticBrandName,
            socialImageUrls: kineticSocialUrls,
            existingFullscreenCount: fullScreenNow,
            blockedRanges: kineticBlocked,
            directed: kineticDirected,
          },
          keepSegments: timeline.keepSegments,
          activeSourcePath,
          matteOutputPath: workspace.file('subject-matte.webm'),
          occupancy: {speaker: occupancy.speaker, source: occupancy.source},
          cutout: kineticYield.cutout,
          ...(personCoverage ? {cutoutCoverage: personCoverage} : {}),
          upload: (localPath, extension) => uploadSourceVideo(localPath, extension),
          extract: extractSubjectMatte,
          segmentationConfigured: kineticYield.segmentationConfigured,
        });
        warnings.push(...kineticSubject.warnings);
        kineticForeground = kineticSubject.foreground;
        if (polishPath) warnings.push(`polish_kinetic_led:${flags.kineticLed ? 'on' : 'off'}`);
        let craft = await runCraftTemplateStage({
          polishSkill: polishSkill.skill,
          words: captionWords,
          durationSec: timeline.outputDurationSec,
          contentType: contentProfile?.contentType ?? null,
          screenshotUrls: [...new Set(slotUrls(['screenshot', 'product']))],
          imageUrls: [...new Set(templateStillUrls)],
          logoSrc: slotUrls(['logo'])[0],
          existingFullscreenCount: fullScreenNow,
          brandName: kineticBrandName,
          socialImageUrls: kineticSocialUrls,
          subjectMatte: kineticSubject.subjectMatte,
          subjectBox: kineticSubject.subjectBox,
          directed: kineticDirected,
          kineticLed: kineticLedStyle,
          matteBudgetSec: kineticMatteBudgetSec,
          accent: kineticLedStyle ? KINETIC_LED_CONFIG.style.accent : editPalette?.accent,
          ground: kineticLedStyle ? KINETIC_LED_CONFIG.style.background : editPalette?.ground,
          ink: kineticLedStyle ? KINETIC_LED_CONFIG.style.primaryText : craftInk,
          blockedRanges: [
            ...craftHookBlocked,
            ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
            ...(motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
            ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
            ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
            ...(explainerMount ? explainerMount.layoutTrack.filter(span => span.layout !== 'explainer_a').map(span => ({start: span.start, end: span.end})) : []),
            ...(newsroomLayoutTrack ? newsroomLayoutTrack.filter(span => span.layout !== 'newsroom_host').map(span => ({start: span.start, end: span.end})) : []),
          ],
          publish: {upload: input.motionWorkerOptions?.upload, captionBottomFrac: broll.caption.bottomFrac ?? undefined},
        });
        warnings.push(...craft.warnings);
        // A range-limited person matte is transparent outside the ranges it was built for. A hero beat published OUTSIDE them would draw the type with no presenter in front of it, so it is dropped (reported, never silent).
        const outsideMatte = heroBeatsOutsideCoverage(craft.published, kineticSubject.coverage);
        if (outsideMatte.length > 0) {
          const droppedIds = new Set(outsideMatte.map(item => item.graphic.id));
          craft = {...craft, published: craft.published.filter(item => !droppedIds.has(item.graphic.id)), graphics: craft.graphics.filter(graphic => !droppedIds.has(graphic.id))};
          for (let i = 0; i < outsideMatte.length; i += 1) warnings.push('kinetic_type:environmental:dropped:not_in_matte_ranges');
        }
        if (kineticForeground) {
          // the host foreground only covers hero beats that really PUBLISHED with a real matte (a hero that failed to publish leaves no orphan foreground)
          const live = craft.published
            .filter(item => isMatteBeat(item.beat) && (item.graphic.props as {content?: {occlusion?: string}} | undefined)?.content?.occlusion === 'matte')
            .map(item => ({start: item.beat.start, end: item.beat.end}));
          kineticForeground = live.length > 0 ? {...kineticForeground, spans: live} : undefined;
          if (kineticForeground) warnings.push(`kinetic_type:foreground:${live.length}_spans`);
        }
        if (craft.graphics.length > 0) {
          motion = {...motion, generatedGraphics: [...motion.generatedGraphics, ...craft.graphics].sort((a, b) => a.start - b.start)};
          craftTemplateMute = craft.muteRanges;
        }
      } catch (error) {
        log.warn({error}, 'craft templates failed; continuing without them');
        warnings.push('craft_templates:failed');
      }
    }
    // WP45: LAYER-2 MOTION TEMPLATES (opt-in POLISH_MOTION_TEMPLATES=1; default off = nothing below runs). Not a skill lane: sparse toolkit moves (grid morph / slit carousel / bento camera / stacked cards) INSIDE the active
    // polish skill. Skill (L1) -> allowlist -> planMotionTemplateBeats (L2) -> publish as full-screen library graphics. Runs after the lane resolution, the WP42 explainer mount and the editorial stills / faceless runs, so
    // everything already on the frame is a blocked range. Silent (no SFX), mutes the captions only while a PUBLISHED opaque template owns the frame. A failure places nothing.
    let motionTemplateMute: MuteRange[] = [];
    if (polishPath && flags.motionTemplates) {
      if (!motion) {
        warnings.push('polish_motion_templates:skipped:no_motion');
      } else {
        try {
          const templateHookBlocked = broll.hookTitle && broll.hookDurationSec > 0 ? [{start: broll.hookStartSec ?? 0, end: (broll.hookStartSec ?? 0) + broll.hookDurationSec}] : [];
          for (const overlay of broll.overlays) {
            if (overlay.mediaKind === 'image' && /^https:\/\//i.test(overlay.assetUrl)) templateStillUrls.push(overlay.assetUrl);
          }
          // WP49: toolkit accents / grounds always come from the edit palette of THIS video (never ACME / Mango shell hex).
          const paletteInk =
            editPalette && (editPalette.groundStyle === 'paper_dot' || /^#fff/i.test(editPalette.ground))
              ? editPalette.inkOnAccent
              : editPalette?.text;
          const motionTemplates = await runMotionTemplateStage({
            polishSkill: polishSkill.skill,
            words: captionWords,
            durationSec: timeline.outputDurationSec,
            accent: editPalette?.accent,
            ground: editPalette?.ground,
            ink: paletteInk,
            imageUrls: [...new Set(templateStillUrls)],
            blockedRanges: [
              ...templateHookBlocked,
              ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
              ...(motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
              ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
              ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
              // a mounted Skill B edit / a planned Skill D track owns every non-host layout span: no template over them
              ...(explainerMount ? explainerMount.layoutTrack.filter(span => span.layout !== 'explainer_a').map(span => ({start: span.start, end: span.end})) : []),
              ...(newsroomLayoutTrack ? newsroomLayoutTrack.filter(span => span.layout !== 'newsroom_host').map(span => ({start: span.start, end: span.end})) : []),
            ],
            publish: {upload: input.motionWorkerOptions?.upload, captionBottomFrac: broll.caption.bottomFrac ?? undefined},
          });
          warnings.push(...motionTemplates.warnings);
          if (motionTemplates.graphics.length > 0) {
            motion = {...motion, generatedGraphics: [...motion.generatedGraphics, ...motionTemplates.graphics].sort((a, b) => a.start - b.start)};
            motionTemplateMute = motionTemplates.muteRanges;
          }
        } catch (error) {
          log.warn({error}, 'motion templates failed; continuing without them');
          warnings.push('polish_motion_templates:failed');
        }
      }
    }
    motionTemplateMute = [...motionTemplateMute, ...craftTemplateMute]; // WP54: published frame-owning craft beats mute the captions through the same merge as the WP45 templates
    // WP43: SKILL C (textual motion graphics, opt-in POLISH_TEXTUAL_MG=1; default off = nothing below runs). Sparse Jitter-class designed-type plates (hook / stat / pivot / CTA) over the picture, published as
    // `TextualMgPlate` library graphics (overlay, transparent ground). It coexists with Skill A and Skill B (it never replaces their captions or tracks); the only caption effect is that the captions are muted while a PUBLISHED
    // plate owns the words (merged into the WP11A mute ranges below). Never planned over a full-frame graphic, the hook title, or a mounted explainer's cutaway media. A failure places nothing.
    let textualMgMute: MuteRange[] = [];
    if (polishPath && flags.textualMg) {
      if (!motion) {
        warnings.push('polish_textual_mg:skipped:no_motion');
      } else {
        try {
          const hookBlocked = broll.hookTitle && broll.hookDurationSec > 0 ? [{start: broll.hookStartSec ?? 0, end: (broll.hookStartSec ?? 0) + broll.hookDurationSec}] : [];
          const textualMg = await runTextualMgStage({
            words: captionWords,
            durationSec: timeline.outputDurationSec,
            blockedRanges: [
              ...hookBlocked,
              ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
              ...(motion.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
              ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
              ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
            ],
            publish: {upload: input.motionWorkerOptions?.upload, captionBottomFrac: broll.caption.bottomFrac ?? undefined},
          });
          warnings.push(...textualMg.warnings);
          if (textualMg.graphics.length > 0) {
            motion = {...motion, generatedGraphics: [...motion.generatedGraphics, ...textualMg.graphics].sort((a, b) => a.start - b.start)};
            textualMgMute = textualMg.muteRanges;
          }
        } catch (error) {
          log.warn({error}, 'textual MG plates failed; continuing without them');
          warnings.push('polish_textual_mg:failed');
        }
      }
    }
    // WP52: LIVE CRAFT QA GATES (polish only; pure helpers in craftMutualExclusion.ts). Bubble ban, double-stat exclusion, small-image overlap refusal, sticky-end clamp, palette-repeat report.
    if (polishPath) {
      const bubbles = dropBubbleOverlays(broll.overlays);
      if (bubbles.dropped > 0) {
        broll.overlays = bubbles.kept;
        warnings.push(`polish_craft:bubble_banned:${bubbles.dropped}`);
      }
      if (motion) {
        const compositionOf = new Map((motion.worker?.provenance ?? []).map(item => [item.id, item.compositionId]));
        const contentOf = new Map((motion.director?.graphics ?? []).map(directed => [directed.brief.id, directed.brief.content as Record<string, unknown>]));
        const textOf = (id: string): string => {
          const content = contentOf.get(id) ?? {};
          return Object.values(content).flatMap(value => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])).join(' ');
        };
        const craftGraphics = motion.generatedGraphics.map(graphic => ({id: graphic.id, start: graphic.start, end: graphic.end, compositionId: compositionOf.get(graphic.id), text: textOf(graphic.id)}));
        const stat = dedupeStatKinetic(craftGraphics);
        if (stat.dropIds.length > 0) {
          motion = {...motion, generatedGraphics: motion.generatedGraphics.filter(graphic => !stat.dropIds.includes(graphic.id))};
          warnings.push(...stat.warnings);
        }
        const survivors = craftGraphics.filter(graphic => !stat.dropIds.includes(graphic.id));
        const emphasis = dropDoubleStatEmphasis(survivors, broll.semanticEmphasis ?? []);
        if (emphasis.warnings.length > 0) {
          broll.semanticEmphasis = emphasis.kept;
          warnings.push(...emphasis.warnings);
        }
      }
      const fullScreenRanges = [
        ...(motion?.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
        ...broll.overlays.filter(overlay => overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
      ];
      const candidates = broll.overlays.map((overlay, index) => ({overlay, id: `ov_${index}`})).filter(item => item.overlay.provider !== 'user');
      const refused = refuseOverlappingImages(candidates.map(item => ({...item.overlay, id: item.id})), fullScreenRanges);
      if (refused.refusedIds.length > 0) {
        const refusedOverlays = new Set(candidates.filter(item => refused.refusedIds.includes(item.id)).map(item => item.overlay));
        broll.overlays = broll.overlays.filter(overlay => !refusedOverlays.has(overlay));
        warnings.push(...refused.warnings);
      }
      // F: nothing outlives the next plate / layout change, nor its own spoken words by more than a short hold.
      const boundaries = [
        ...(motion?.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => graphic.start),
        ...(explainerMount ? explainerMount.layoutTrack.filter(span => span.layout !== 'explainer_a').map(span => span.start) : []),
        ...(newsroomLayoutTrack ? newsroomLayoutTrack.filter(span => span.layout !== 'newsroom_host').map(span => span.start) : []),
        ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => overlay.start),
      ];
      const spokenEnd = (text: string, start: number, end: number): number | undefined => {
        const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
        const last = tokens[tokens.length - 1];
        if (!last || tokens.length > 6) return undefined;
        const hit = [...captionWords].reverse().find(word => word.start >= start - 0.5 && word.start <= end && word.text.toLowerCase().replace(/[^a-z0-9]/g, '') === last);
        return hit?.end;
      };
      if (motion) {
        const clamped = clampStickyEnds(motion.generatedGraphics, {
          boundaries,
          spokenEndOf: graphic => {
            const composition = (motion?.worker?.provenance ?? []).find(item => item.id === graphic.id)?.compositionId;
            if (composition !== 'StatHighlight' && composition !== 'BigKineticHeadline') return undefined;
            const content = (motion?.director?.graphics ?? []).find(directed => directed.brief.id === graphic.id)?.brief.content as Record<string, unknown> | undefined;
            return spokenEnd(Object.values(content ?? {}).filter((value): value is string => typeof value === 'string').join(' '), graphic.start, graphic.end);
          },
        });
        if (clamped.warnings.length > 0) {
          motion = {...motion, generatedGraphics: clamped.items};
          warnings.push(...clamped.warnings);
        }
      }
      const emphasisClamped = clampStickyEnds((broll.semanticEmphasis ?? []).map((item, index) => ({...item, id: `em_${index}`})), {boundaries, spokenEndOf: item => spokenEnd(item.text, item.start, item.end)});
      if (emphasisClamped.warnings.length > 0) {
        broll.semanticEmphasis = emphasisClamped.items.map(({id: _id, ...item}) => item);
        warnings.push(...emphasisClamped.warnings);
      }
      warnings.push(...paletteRepeats((motion?.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen').map(graphic => ({id: graphic.id, start: graphic.start, end: graphic.end, style: (motion?.worker?.provenance ?? []).find(item => item.id === graphic.id)?.compositionId ?? 'unknown'}))));
    }
    // WP49: stillness → frame_inset. When the picture sits open (no opaque graphic / cutaway) for too long, retract then restore so the edit stays interactive.
    // Final freeze: no stillness frame insets while the kinetic engine owns the edit (an inset crops the kinetic type; see the frame-inset note after finalizeEdits).
    if (polishPath && !stillnessInsetsAllowed(Boolean(kineticEngineSpec))) warnings.push('kinetic_engine:stillness_insets_skipped');
    if (polishPath && stillnessInsetsAllowed(Boolean(kineticEngineSpec))) {
      const stillnessBlocked = [
        ...(broll.frameInsets ?? []).map(inset => ({start: inset.start, end: inset.end})),
        ...broll.clips.map(clip => ({start: clip.start, end: clip.end})),
        ...(motion?.generatedGraphics ?? []).filter(graphic => graphic.placement.mode === 'full_screen' || graphic.placement.mode === 'split_screen').map(graphic => ({start: graphic.start, end: graphic.end})),
        ...broll.overlays.filter(overlay => overlay.layout === 'split' || overlay.layout === 'composite' || overlay.layout === 'cutaway').map(overlay => ({start: overlay.start, end: overlay.end})),
        ...(broll.mediaContainers ?? []).map(item => ({start: item.start, end: item.end})),
        ...(explainerMount ? explainerMount.layoutTrack.filter(span => span.layout !== 'explainer_a').map(span => ({start: span.start, end: span.end})) : []),
        ...(newsroomLayoutTrack ? newsroomLayoutTrack.filter(span => span.layout !== 'newsroom_host').map(span => ({start: span.start, end: span.end})) : []),
        ...(broll.hookTitle && broll.hookDurationSec > 0 ? [{start: broll.hookStartSec ?? 0, end: (broll.hookStartSec ?? 0) + broll.hookDurationSec}] : []),
      ];
      const stillness = planStillnessFrameInsets({
        durationSec: timeline.outputDurationSec,
        blockedRanges: stillnessBlocked,
        existingInsets: broll.frameInsets ?? [],
        // WP56: prefer paper / Color Director ground as margin; black only on ink grounds
        marginColor:
          editPalette?.groundStyle === 'ink_black' || editPalette?.groundStyle === 'none'
            ? editPalette.ground
            : editPalette?.ground && /^#[0-9a-fA-F]{6}$/.test(editPalette.ground)
              ? editPalette.ground
              : '#FAFAF7',
      });
      warnings.push(...stillness.warnings);
      if (stillness.insets.length > 0) {
        broll.frameInsets = [...(broll.frameInsets ?? []), ...stillness.insets].sort((a, b) => a.start - b.start);
      }
    }
    // WP11A: one text job at a time: the captions are muted while a graphic that owns the spoken words is on screen (polish only).
    const muteRangesWp11a = polishPath && motion
      ? captionMuteRanges({
          graphics: motion.generatedGraphics,
          contentById: new Map((motion.director?.graphics ?? []).map(directed => [directed.brief.id, directed.brief.content])),
          captionWords,
          // WP11B: every other on-screen text that repeats spoken words mutes the captions too (kinetic text, emphasis pops, chip / lockup overlays).
          textItems: [
            ...(broll.motionGraphics ?? []).map(item => ({start: item.start, end: item.end, text: item.text})),
            ...(broll.semanticEmphasis ?? []).map(item => ({start: item.start, end: item.end, text: item.text})),
            ...broll.overlays.map(item => ({start: item.start, end: item.end, text: item.overlayText ?? ''})),
          ],
        })
      : [];
    // Kinetic engine v2: the typography track owns every spoken word (a coverage fill guarantees it), so ordinary subtitles are muted for the whole edit; other editing modes keep their captions.
    // Phase 5.23: an ACTIVE Subject Stage owns its text too (subjectStageTextOwnership below): ordinary captions are muted for the whole run.
    // Phase 5.27C: an active Subject Stage mutes the ordinary captions only where it DRAWS (its other text lanes are cleared by the ownership below); the legacy planner path keeps the whole run
    const stageDrawn = subjectStagePayload ? subjectStageDrawnWindows(subjectStagePayload) : null;
    // Kinetic + creator B-roll: Kinetic type owns talking-head time only. Full-frame cutaway windows lose their kinetic events (B-roll wins) and keep the ordinary captions (not muted there): never both on the same words.
    let kineticBrollWindows: ReturnType<typeof brollCoverageWindows> = [];
    if (kineticEngineSpec && !subjectStagePayload) {
      kineticBrollWindows = brollCoverageWindows(broll.overlays);
      const split = splitKineticSpecForBroll(kineticEngineSpec, kineticBrollWindows);
      kineticEngineSpec = split.spec;
      warnings.push(...split.warnings);
      // the person matte is never drawn over a cutaway / split window (the presenter would cover the B-roll); its text there was dropped above
      if (kineticEngineForeground && kineticBrollWindows.length > 0) kineticEngineForeground = {...kineticEngineForeground, spans: subtractSpans(kineticEngineForeground.spans, kineticBrollWindows)};
    }
    const muteRanges: MuteRange[] = subjectStagePayload ? (stageDrawn ? mergeMuteRanges(stageDrawn.map(w => ({startSec: w.start, endSec: w.end}))) : [{startSec: 0, endSec: timeline.outputDurationSec}]) : kineticEngineSpec ? kineticCaptionMuteRanges(kineticBrollWindows, timeline.outputDurationSec) : textualMgMute.length > 0 || motionTemplateMute.length > 0 || visualBackendMute.length > 0 ? mergeMuteRanges([...muteRangesWp11a, ...textualMgMute, ...motionTemplateMute, ...visualBackendMute]) : muteRangesWp11a;
    if (muteRanges.length > 0) warnings.push(`polish_captions:muted_for_graphics:${muteRanges.length}`);
    // WP12D + WP27: local SFX hits on polish explain; optional music bed from POLISH_MUSIC_BED_URL (licensed URL only — never scraped).
    let audioDesign = broll.audioDesign;
    let placementForSfx: Placement | null = null; // set when the bed was placed; the SFX snapper needs its beat grid
    let placedBrief: MusicBrief | null = null;
    // Phase SFX-3E: the voice state the bed step established (null = not measured: no generated `talking` bed). The SFX step reuses it.
    let productionVoice: VoiceLoudnessState | null = null;
    if (polishPath && motion) {
      const framedWindows = (broll.mediaContainers ?? [])
        .filter(container => (container as {canvasStyle?: string}).canvasStyle === 'blur_self' || container.mode === 'rounded_window')
        .map(container => ({start: container.start}));
      const scheduled = schedulePolishSfxHits({
        // WP43: Skill C plates carry no SFX this cycle (no hit tied to the snaps). WP45: motion-template beats are silent too.
        graphics: motion.generatedGraphics.filter(graphic => !graphic.id.startsWith(TEXTUAL_MG_GRAPHIC_ID_PREFIX)).filter(graphic => !graphic.id.startsWith(MOTION_TEMPLATE_GRAPHIC_ID_PREFIX)).map(graphic => ({
          start: graphic.start,
          end: graphic.end,
          placementMode: graphic.placement.mode,
          // WP14F: pass recipeId from plate props so vernacular peaks (whoosh/pop/hit) fire with the entrance.
          recipeId: typeof graphic.props?.recipeId === 'string' ? graphic.props.recipeId : undefined,
        })),
        transitions: (broll.transitions ?? []).map(transition => ({at: transition.at, keyword: transition.keyword})),
        framedWindows,
        existing: audioDesign?.hits,
        // Voice-first: a new edit never gets a hit right after a word onset. Saved blueprints are not rescheduled, so they keep their stored hits.
        wordOnsetsSec: captionWords.map(word => word.start),
      });
      if (scheduled.maskedByWord > 0) log.info({maskedByWord: scheduled.maskedByWord}, 'sfx.word_mask');
      if (scheduled.hits.length > 0) {
        audioDesign = {
          ducking: audioDesign?.ducking ?? true,
          sfx: audioDesign?.sfx ?? [],
          hits: scheduled.hits,
          ...(audioDesign?.musicMood ? {musicMood: audioDesign.musicMood} : {}),
          ...(audioDesign?.musicUrl ? {musicUrl: audioDesign.musicUrl, musicGain: audioDesign.musicGain, duckedGain: audioDesign.duckedGain} : {}),
        };
        if (scheduled.added > 0) warnings.push(`polish_sfx:hits:${scheduled.hits.length}`);
      }
    }
    // Bed attaches on polish even when motion graphics are off. Licensed URL wins; generated fills only when empty.
    if (polishPath) {
      const bedUrl = (env.POLISH_MUSIC_BED_URL ?? '').trim();
      // Await the specialist here (before the blueprint is built). Times out fail-open without killing the paid child.
      const musicPlan = broll.musicPending ? await awaitMusicPlan(broll.musicPending) : null;
      let resolved = resolveMusicBed({
        licensed: bedUrl ? {url: bedUrl} : audioDesign?.musicUrl ? {url: audioDesign.musicUrl} : null,
        generated: musicPlan?.url
          ? {url: musicPlan.url, bpm: musicPlan.bpm, key: musicPlan.musicalKey, seed: musicPlan.seed, cacheKey: musicPlan.cacheKey, integratedLufs: musicPlan.integratedLufs, costUsd: musicPlan.costUsd}
          : null,
        source: resolveBedSource(),
      });
      // Phase SFX-3E: the generated bed's level comes from explicit transcript and voice states (stages/music/productionAudioSafety.ts -> bgmFailSafe.ts).
      // No assumed voice level: a failed or invalid measurement mutes the bed; unknown speech timing holds it at the speech level (never pause or open).
      // Valid speech + a measured voice gives exactly the previous buildDuckEnvelope result.
      let bedDuck: ReturnType<typeof buildDuckEnvelope> | null = null;
      let bedVoLufs: number | undefined;
      let bedLoudnessProvenance: {status: 'measured'; lufs: number} | undefined;
      const bgmPolicyName = resolveBgmPolicy();
      if (resolved?.source === 'generated') {
        const preset = resolveDuckPreset();
        const measured = preset === 'talking' ? await measureVoLufs({audioPath: audio.path, words: captionWords, segments: timeline.keepSegments, agentsDir: musicAgentsDir()}) : undefined;
        const bed = productionGeneratedBed({
          preset,
          // The transcription succeeded (a failure throws above); transcription.words is its raw result.
          transcript: productionTranscriptState({transcriptionSucceeded: true, rawWordCount: transcription.words.length, captionWords, durationSec: timeline.outputDurationSec}),
          sourceHasAudio: originalProbe.hasAudio,
          measuredVoLufs: measured,
          words: captionWords,
          durationSec: timeline.outputDurationSec,
          // Phase SFX-3G: passed as received; a missing or invalid loudness withholds the bed (never the assumed -16).
          bedLufs: resolved.integratedLufs,
          releaseSec: resolveDuckReleaseSec(),
          // Generated-BGM level policy: voice_first_v2 (-24 / -15 / -10) by default, MUSIC_BED_POLICY=v1 restores -18 / -9 / -4 (stages/music/bgmPolicy.ts).
          policy: bgmPolicyName,
        });
        productionVoice = bed.voice;
        warnings.push(...bed.warnings);
        if (bed.action === 'mute') {
          log.warn({videoId: musicVideoId, reason: bed.reason}, 'music.bed_muted_fail_safe');
          resolved = null;
        } else {
          bedDuck = bed.duck;
          bedVoLufs = bed.voLufs;
          bedLoudnessProvenance = bed.bedLoudness;
        }
      }
      if (resolved) {
        const voLufs = bedVoLufs;
        const duck = bedDuck;
        audioDesign = toAudioDesign({existing: audioDesign, resolved, duck, mood: musicPlan?.mood, voLufs, ...playbackFromPlan(musicPlan)});
        audioDesign = {
          ...audioDesign,
          musicProvenance: {
            source: resolved.source === 'licensed' ? 'licensed' : musicPlan?.fromPool ? 'pool' : 'generated',
            ...(musicPlan?.mood ? {mood: musicPlan.mood} : {}),
            costUsd: resolved.source === 'licensed' ? 0 : musicPlan?.costUsd ?? 0,
            ...(musicPlan?.cacheKey ? {cacheKey: musicPlan.cacheKey} : {}),
            ...(musicPlan?.fallbackReason ? {fallbackReason: musicPlan.fallbackReason} : {}),
            // Phase SFX-3H: the bed loudness the duck uses was measured (renderSafety.ts trusts only a recorded provenance).
            ...(bedLoudnessProvenance ? {bedLoudness: bedLoudnessProvenance, bgmPolicy: bgmPolicyName} : {}),
          },
        };
        // Lambda fetches these over the network: a local path or non-HTTPS URL would render silence. Drop the bed instead.
        // Development only: with STORAGE_BACKEND=local (refused in production) every object, the source included, lives on this machine and the render is local, so a local bed is reachable.
        const unreachable = localStorageActive() ? [] : nonPublicBedUrls(audioDesign);
        if (unreachable.length > 0) {
          log.warn({fields: unreachable.map(item => item.field)}, 'music.bed_url_not_public');
          warnings.push('music:bed_url_not_public');
          audioDesign = toAudioDesign({existing: audioDesign, resolved: null});
        }
        // Personalised placement (MUSIC_PERSONALIZE, new edits only): start on a downbeat, lift at the hook, end on a bar line. Fields only; no gain changes.
        if (personalizeEnabled() && resolved.source === 'generated' && audioDesign.musicUrl) {
          const ctaAt = ctaWindowsOf(captionWords, timeline.outputDurationSec)[0]?.start ?? null;
          const planned = planPlacement({
            videoId: musicVideoId,
            words: captionWords,
            durationSec: timeline.outputDurationSec,
            visualMood: contentProfile?.mood,
            contentType: contentProfile?.contentType,
            fallbackFamily: resolveMoodPool(contentProfile?.mood || 'neutral talking-head') as MusicFamily,
            cutTimesSec: (broll.transitions ?? []).map(item => item.at),
            zoomTimesSec: zoomTriggers.map(item => item.start),
            plateTimesSec: (motion?.generatedGraphics ?? []).map(item => item.start),
            popTimesSec: (broll.semanticEmphasis ?? []).map(item => item.start),
            hookStartSec: broll.hookStartSec,
            hookDurationSec: broll.hookDurationSec,
            ctaAtSec: ctaAt,
            bed: musicPlan?.placement,
          });
          placementForSfx = planned.placement;
          placedBrief = planned.brief;
          audioDesign = withPlacement(audioDesign, planned.placement);
          audioDesign = {
            ...audioDesign,
            musicProvenance: {
              ...(audioDesign.musicProvenance as NonNullable<AudioDesign['musicProvenance']>),
              ...(musicPlan?.fallbackTier ? {fallbackTier: musicPlan.fallbackTier} : {}),
              brief: {style: planned.brief.style, family: planned.brief.family, bpm: planned.brief.bpm, key: planned.brief.key, speechWpm: planned.brief.speechWpm, arc: planned.brief.arc, energy: planned.brief.energy, hookAtSec: planned.brief.hookAtSec},
              ...(musicPlan?.style ? {bedStyle: musicPlan.style} : {}),
              bedMeasuredLiftSec: musicPlan?.placement?.liftSec ?? null,
              liftAtVideoSec: planned.placement.liftAtVideoSec,
              startsOnDownbeat: planned.placement.startsOnDownbeat,
              placementReason: planned.placement.reason,
            },
          };
          log.info(
            {videoId: musicVideoId, ...planned.placement, barLinesSec: undefined, beatsSec: undefined, bedStyle: musicPlan?.style, requestedArc: musicPlan?.arc, hookAtSec: planned.brief.hookAtSec},
            'music.placement',
          );
        }
        // Loudness-aware ducking (Phase 3.1), for every generated bed that has a per-bar loudness map, whether or not it was placed: gain = (voice + offset) -
        // the loudness of the bed section actually playing at that moment (after the placement offset, the carved crossfade and the loop hand-off).
        // Without placement the bed plays from 0 and the loop takes over at the end of the full bed on a long timeline, as MusicBedTrack does.
        // A bed with no map (older) gets no track and keeps the static gains.
        if (resolved.source === 'generated' && audioDesign.duck && !audioDesign.duck.bedLoudness) {
          const placed = placementForSfx as Placement | null;
          const legacyLoopFrom = timeline.outputDurationSec > LOOP_THRESHOLD_SEC && musicPlan?.placement?.hasLoop ? musicPlan.placement.fullDurationSec ?? null : null;
          const track = buildBedLoudnessTrack({
            bed: musicPlan?.placement,
            startOffsetSec: placed?.startOffsetSec ?? 0,
            loopFromSec: placed ? placed.loopFromSec : legacyLoopFrom,
            durationSec: timeline.outputDurationSec,
            duck: audioDesign.duck as unknown as DuckEnvelope,
            carved: Boolean(audioDesign.musicCarvedUrl),
          });
          if (track) {
            audioDesign = {...audioDesign, duck: {...audioDesign.duck, bedLoudness: track}};
            const loudnessDuck = loudnessCorrectionRange(audioDesign.duck as unknown as DuckEnvelope);
            if (loudnessDuck && audioDesign.musicProvenance) audioDesign = {...audioDesign, musicProvenance: {...audioDesign.musicProvenance, loudnessDuck}};
          }
        }
        warnings.push(resolved.source === 'licensed' ? 'polish_music:bed:env' : 'music:bed:generated');
      }
    }
    // SFX: beat snapping and the catalog hook/CTA (Phase 3, only for a placed bed), then the human SFX library (remotion/public/sfx-library).
    // Empty or absent catalog and no placement: this block does nothing and the blueprint is unchanged.
    if (audioDesign) {
      const catalog = loadSfxCatalog();
      const wordOnsetsSec = captionWords.map(word => word.start);
      const placement = placementForSfx as Placement | null;
      const wantsHookCta = catalog.entries.some(entry => entry.tobeused.includes('hook') || entry.tobeused.includes('cta'));
      if (placement && ((placement.beatsSec.length > 0 && (audioDesign.hits?.length ?? 0) > 0) || wantsHookCta)) {
        const snapped = snapHitsToBeats(audioDesign.hits ?? [], {
          beatsSec: placement.beatsSec,
          barLinesSec: placement.barLinesSec,
          wordOnsetsSec,
          durationSec: timeline.outputDurationSec,
          catalog: catalog.entries,
          ctaAtSec: placedBrief?.ctaAtSec ?? null,
        });
        audioDesign = {
          ...audioDesign,
          hits: snapped.hits,
          ...(audioDesign.musicProvenance ? {musicProvenance: {...audioDesign.musicProvenance, sfxSnapped: snapped.stats.snapped, sfxDropped: snapped.stats.dropped}} : {}),
        };
        log.info({videoId: musicVideoId, ...snapped.stats}, 'sfx.beat_snap');
      }
      // Phase SFX-3E: voice-relative SFX levels only from a measured voice (stages/music/productionAudioSafety.ts). A failed or invalid measurement drops
      // the SFX; built-in hits keep their fixed volumes. Then each hit gets sourceChannels when its file's channel count is known (the renderer compensates
      // a mono source once, remotion/src/lib/sfxPlaybackVolume.ts). Selection, timing, masks and levels are otherwise unchanged.
      if (audioDesign.hits?.length) {
        const leveled = await levelProductionSfx({
          hits: audioDesign.hits,
          catalogEntries: catalog.entries,
          videoId: musicVideoId,
          offsetLu: sfxVoiceOffsetLu(),
          wordOnsetsSec,
          voice: productionVoice,
          voiceTrack: voiceTrackFromProbe(originalProbe.hasAudio),
          measureVoice: () => measureVoLufs({audioPath: audio.path, words: captionWords, segments: timeline.keepSegments, agentsDir: musicAgentsDir()}),
        });
        warnings.push(...leveled.warnings);
        if (leveled.catalogStats) log.info({videoId: musicVideoId, ...leveled.catalogStats, voiceSource: leveled.voice?.status ?? 'not_measured'}, 'sfx.catalog_applied');
        audioDesign = {...audioDesign, hits: await resolveHitChannels(leveled.hits)};
      }
    }
    // V1 Match Cut shutter sound: one hit per Match Cut event, at its first frame, and nothing when there is no Match Cut. Leveled from the measured voice at the SFX policy offset;
    // dropped (never played unleveled) when the voice cannot be measured. The log line is the number that proves the voice-first rule (peak vs voice, overlap with word onsets).
    if (kineticEngineSpec && flags.matchCutShutter && kineticEngineSpec.events.some(e => e.matchCut?.shutter)) {
      const voLufs = await measureVoiceLufs(audio.path, env.FFMPEG_PATH);
      const shutter = matchCutShutterHits(kineticEngineSpec, {voLufs, wordOnsetsSec: captionWords.map(word => word.start), wordSpansSec: captionWords.map(word => [word.start, word.end] as const)});
      log.info({videoId: musicVideoId, ...shutter.report}, 'match_cut.audio');
      warnings.push(shutter.report.dropped ? `match_cut:audio_dropped:${shutter.report.dropped}` : `match_cut:shutter:cuts=${shutter.report.matchCuts},hits=${shutter.report.hits},omitted_for_speech=${shutter.report.omittedForSpeech},peak_vs_voice_lu=${shutter.report.peakVsVoiceLu}`);
      if (shutter.hits.length > 0) {
        audioDesign = {...audioDesign, ducking: audioDesign?.ducking ?? true, sfx: audioDesign?.sfx ?? [], hits: [...(audioDesign?.hits ?? []), ...shutter.hits].sort((a, b) => a.at - b.at)};
      }
    }
    // 2026-11-26: every creator asset appears ONCE. Any later lane that re-placed an upload (filler clips, the director) loses to the first placement.
    if (polishPath) {
      const once = useEachUserAssetOnce(broll.clips, broll.overlays);
      broll.clips = once.clips;
      broll.overlays = once.overlays;
      if (once.removed > 0) warnings.push(`polish_assets:duplicate_use_removed:${once.removed}`);
    }
    let stageCutaways: NonNullable<SubjectStageBlueprint['cutaways']> = [];
    if (kineticEngineSpec) {
      // Phase 5.13: last line of defence, after every stage that can append text and immediately before the blueprint is assembled. A correct run changes nothing here; anything removed was added
      // after the edit ledger was summarised and is reported as kinetic_engine:late_text_removed:*. Pictures are kept.
      const guard = kineticFinalTextGuard({hookTitle: broll.hookTitle, openingTreatment: openingSpec, motionGraphics: broll.motionGraphics, semanticEmphasis: broll.semanticEmphasis, behindSubjectTexts: finalized.behindSubjectTexts, overlays: broll.overlays, explainerLane: Boolean(explainerMount)});
      broll.hookTitle = guard.hookTitle;
      openingSpec = guard.openingTreatment;
      broll.motionGraphics = guard.motionGraphics;
      broll.semanticEmphasis = guard.semanticEmphasis;
      finalized.behindSubjectTexts = guard.behindSubjectTexts;
      broll.overlays = guard.overlays;
      if (guard.dropExplainerLane) explainerMount = null;
      warnings.push(...guard.warnings);
      // 2026-11-28 (owner): every Kinetic split / cutaway asset by orientation (landscape = split, portrait = full frame), drawn once and sharp (no blurred copy, no dark
      // caption plate), and the split's speaker half framed by the real head position (RVM matte, else the measured speaker box on 9:16 footage). No extra calls.
      const sourceTall = originalProbe.width > 0 && originalProbe.height / originalProbe.width > 1.7 && originalProbe.height / originalProbe.width < 1.85;
      const headSource: SpeakerHeadSource = kineticMatteGrid
        ? {kind: 'matte', grid: kineticMatteGrid, fps: outputFps}
        : occupancy.source === 'vision' && sourceTall
          ? {kind: 'box', headTopFrac: occupancy.speaker.y}
          : {kind: 'none'};
      const brollGuard = guardKineticBroll(broll.overlays, headSource);
      broll.overlays = brollGuard.overlays;
      warnings.push(...brollGuard.warnings);
    } else if (subjectStagePayload) {
      // Phase 5.23: the Subject Stage pipeline owns every word on screen (its stage text is in the payload); the other text lanes are cleared here, immediately before assembly.
      // Phase 5.27C: captions are muted only where the stage actually draws (the legacy planner path keeps the whole-run ownership)
      const drawnWindows = subjectStageDrawnWindows(subjectStagePayload);
      const owned = subjectStageTextOwnership({durationSec: timeline.outputDurationSec, hookTitle: broll.hookTitle, openingTreatment: openingSpec, motionGraphics: broll.motionGraphics, semanticEmphasis: broll.semanticEmphasis, behindSubjectTexts: finalized.behindSubjectTexts, overlays: broll.overlays, drawnWindows});
      broll.hookTitle = owned.hookTitle;
      openingSpec = owned.openingTreatment;
      broll.motionGraphics = owned.motionGraphics;
      broll.semanticEmphasis = owned.semanticEmphasis;
      finalized.behindSubjectTexts = owned.behindSubjectTexts;
      broll.overlays = owned.overlays;
      warnings.push(...owned.warnings);
      // Phase 5.24: the stage owns its pictures too: only cutaways it adopts into its own plan are drawn; unrequested B-roll never covers the person
      const pictures = subjectStagePictureOwnership({spans: subjectStagePayload.spans, clips: broll.clips, overlays: broll.overlays, mediaContainers: broll.mediaContainers, frameInsets: broll.frameInsets, words: captionWords, requested: subjectStageRequestedCutaways, drawnWindows});
      stageCutaways = pictures.cutaways; // merged into the stage payload at assembly (the payload itself is never touched here)
      broll.clips = pictures.clips;
      broll.overlays = pictures.overlays;
      // speaker-reshaping layers would break the matte's registration with her: REMOVED in place (nothing is ever added here)
      broll.mediaContainers?.splice(0);
      broll.frameInsets?.splice(0, broll.frameInsets.length, ...pictures.frameInsets); // Phase 5.27C: insets clear of every drawn window are kept
      warnings.push(...pictures.warnings);
    }
    // 2026-12-08 P4 (experimental, POLISH_LAYERED_EXPLAINER_ASSETS default off): the creator's answers to the layered requests are placed on THIS stage by purpose, and its captions come
    // from the shared kinetic typography engine per region (Basic over full-frame B-roll). Captions are muted only where the stage's own compositions draw the words. No model call.
    // the stage payload itself is never reassigned here (Phase 5.23 ownership invariant): the layered result is a separate value that replaces it at assembly
    let layeredMute: MuteRange[] | undefined;
    let layeredStage: SubjectStageBlueprint | undefined;
    // 2026-12-08 owner decision: also with no upload (every request skipped, or the first pass before the gate): the shared-engine captions still apply, full-frame
    if (subjectStagePayload && layeredAsks) {
      try {
        const assetById = new Map([...(userAssetIdByUrl ?? new Map<string, string>())].map(([url, id]) => [id, {url, mediaKind: mediaKindOfUrl(url), ...(userAssetSize.get(url) ?? {})}] as const));
        const grid = await sampleStillGrid(occupancyStill, 16).catch(() => null);
        const identity = resolveKineticIdentity(input.captionPreset, warnings);
        const layered = await composeLayeredExplainerStage({
          payload: subjectStagePayload, cutaways: stageCutaways, brief: assetBrief as never, assetById: assetById as never, captionWords,
          durationSec: timeline.outputDurationSec, fps: outputFps, width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT,
          speakerBox: coverBoxToComposition(occupancy.speaker, {w: originalProbe.width, h: originalProbe.height}, {w: OUTPUT_WIDTH, h: OUTPUT_HEIGHT}, FULLSCREEN_OBJECT_POSITION),
          ...(identity ? {identity: identity as never} : {}), ...(grid ? {plate: {...plateFromRgb(grid), grid}} : {}), zoomTriggers, director: null,
        });
        warnings.push(...layered.warnings);
        if (layered.applied) {
          layeredStage = layered.payload;
          stageCutaways = layered.cutaways as typeof stageCutaways;
          layeredMute = mergeMuteRanges(stageOwnedWindows(layered.payload.spans).map(w => ({startSec: w.start, endSec: w.end})));
        }
      } catch (error) {
        warnings.push(`layered_explainer:failed:${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`); // the stage ships as it was built (no layered additions)
      }
    }
    const blueprint: TimelineBlueprint = {
      schemaVersion: visualDirectorV2 || northStar ? 2 : 1,
      blueprintId: `bp_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
      createdAt: new Date().toISOString(),
      videoUrl: activePublicVideoUrl,
      originalVideoUrl: deliveryShaping ? publicVideoUrl : undefined,
      languageCode: resolvedLanguage,
      detectedLanguage: transcription.detectedLanguage,
      fps: outputFps,
      width: OUTPUT_WIDTH,
      height: OUTPUT_HEIGHT,
      sourceDurationSec: round(activeDurationSec),
      outputDurationSec: round(timeline.outputDurationSec),
      words: activeWords.map(word => ({
        text: word.text,
        start: round(word.start),
        end: round(word.end),
      })),
      captionWords,
      transcript: transcription.transcript,
      trimExclusions: trim.trimExclusions,
      keepSegments: timeline.keepSegments,
      zoomTriggers,
      brollClips: broll.clips,
      depthOverlays: resolvedCutout.videoUrl
        ? broll.depthOverlays ?? []
        : [],
      insetReveals: broll.insetReveals ?? [],
      deliveryShaping,
      hookTitle: broll.hookTitle,
      hookSubtitle: '',
      hookDurationSec: broll.hookDurationSec,
      hookStartSec: broll.hookStartSec ?? 0,
      hookStyle: broll.hookStyle,
      hookAnchor,
      visualOverlays: broll.overlays,
      transitions: broll.transitions,
      motionGraphics: broll.motionGraphics ?? [],
      mediaContainers: broll.mediaContainers ?? [],
      frameInsets: broll.frameInsets ?? [],
      semanticEmphasis: broll.semanticEmphasis ?? [],
      ...(motion ? {generatedGraphics: motion.generatedGraphics} : {}),
      ...(muteRanges.length > 0 ? {captionMuteRanges: muteRanges} : {}),
      ...(layeredMute ? {captionMuteRanges: layeredMute} : {}), // P4 layered explainer: muted only under the stage's own text compositions (replaces the whole-stage mute)
      ...(gradeBeats.length > 0 ? {gradeBeats} : {}),
      ...(impactFx && !impactFxIsEmpty(impactFx.fx) ? {impactFx: impactFx.fx} : {}),
      ...(explainerMount ? {explainerLayoutTrack: explainerMount.layoutTrack, explainerClaimBeats: explainerMount.claimBeats} : {}),
      ...(newsroomLayoutTrack ? {newsroomLayoutTrack} : {}),
      ...(editPalette
        ? {
            editPalette: {
              id: editPalette.id,
              accent: editPalette.accent,
              ground: editPalette.ground,
              groundDot: editPalette.groundDot,
              groundStyle: editPalette.groundStyle,
              text: editPalette.text,
              inkOnAccent: editPalette.inkOnAccent,
              reason: editPalette.reason,
            },
          }
        : {}),
      ...(finalized.behindSubjectTexts.length ? {behindSubjectTexts: finalized.behindSubjectTexts} : {}),
      ...(openingSpec ? {openingTreatment: openingSpec} : {}),
      speakerCutout: resolvedCutout,
      // WP55 phase 2: the cut-aware person foreground drawn above kinetic environmental type (separate from speakerCutout: a range-limited matte must not drive the full-length depth / behind-subject tracks)
      ...(kineticEngineSpec ? {kinetic: kineticEngineSpec} : {}),
      ...(kineticForeground ? {subjectForeground: {videoUrl: kineticForeground.videoUrl, spans: kineticForeground.spans}} : {}),
      ...(!kineticForeground && kineticEngineSpec && kineticEngineForeground && kineticEngineForeground.spans.length > 0 ? {subjectForeground: kineticEngineForeground} : {}), // Phase 5: the Kinetic V2 matte foreground (the template path above never runs when the engine owns the edit)
      // SUBJECT STAGE (only when POLISH_SUBJECT_STAGE ran with a usable matte; absent otherwise)
      ...(subjectStagePayload ? {subjectStage: subjectStagePayload} : {}),
      // Phase 5.24: the full-screen cutaways the Subject Stage adopted into its own plan (subjectStagePictureOwnership)
      ...(subjectStagePayload && stageCutaways.length > 0 ? {subjectStage: {...subjectStagePayload, cutaways: stageCutaways}} : {}),
      // P4 layered explainer (flag off = absent): the stage with the placed uploads, the room level and the shared-engine caption regions
      ...(layeredStage ? {subjectStage: {...layeredStage, ...(stageCutaways.length > 0 ? {cutaways: stageCutaways} : {})}} : {}),
      captionDirection: broll.caption,
      ...(legibility ? {legibility} : {}),
      ...(mvpLike && broll.evidence ? {evidence: broll.evidence} : {}),
      // WP8I: also on cuts / polish (the shipping profiles): without it the Lambda render path has no audio expectation and a silent render of a source with audio would pass the output check.
      ...(mvpLike || speechCutsOn ? {sourceHasAudio: originalProbe.hasAudio} : {}),
      audioDesign,
      ...designFields.fields,
      colorGradeLut: normalizeLutId(input.colorGradeLut) || '',
      suggestedLutIds: broll.suggestedLutIds ?? [],
      preferredLutId: normalizeLutId(broll.preferredLutId) || '',
      editThesis: broll.editThesis,
      cta: broll.cta,
      ...(assetBrief ? {assetBrief, editReadiness: computeEditReadiness(assetBrief)} : {}),
      ...(brollOpportunities ? {brollOpportunities} : {}),
      directorReport: broll.directorReport,
      assembler: broll.assembler,
      tracks: [
        ...(deliveryShaping
          ? [
              {
                id: 'delivery_shaping',
                kind: 'delivery_shaping' as const,
                zIndex: 0,
                elements: deliveryShaping.ops as unknown as Array<
                  Record<string, unknown>
                >,
              },
            ]
          : []),
        {
          id: 'overlay',
          kind: 'overlay',
          zIndex: 20,
          elements: broll.overlays as unknown as Array<Record<string, unknown>>,
        },
        {
          id: 'broll',
          kind: 'broll',
          zIndex: 10,
          elements: broll.clips as unknown as Array<Record<string, unknown>>,
        },
        {
          id: 'depth_overlay',
          kind: 'depth_overlay',
          zIndex: 12,
          elements: (broll.depthOverlays ?? []) as unknown as Array<
            Record<string, unknown>
          >,
        },
        {
          id: 'inset_reveal',
          kind: 'inset_reveal',
          zIndex: 11,
          elements: (broll.insetReveals ?? []) as unknown as Array<
            Record<string, unknown>
          >,
        },
      ],
      stats: {
        wordCount: activeWords.length,
        sentenceCount: sentences.length,
        silenceCutCount: trim.trimExclusions.length,
        silenceRemovedSec: trim.removedSec,
        zoomTriggerCount: zoomTriggers.length,
        brollClipCount: broll.clips.length,
        depthOverlayCount: (broll.depthOverlays ?? []).length,
        insetRevealCount: (broll.insetReveals ?? []).length,
        deliveryOperationCount: deliveryShaping?.ops.length ?? 0,
        visualOverlayCount: broll.overlays.length,
        splitCount: broll.overlays.filter(overlay => overlay.layout === 'split').length,
        transitionCount: broll.transitions.length,
        motionGraphicCount: (broll.motionGraphics ?? []).length,
        mediaContainerCount: (broll.mediaContainers ?? []).length,
        frameInsetCount: (broll.frameInsets ?? []).length,
        semanticEmphasisCount: (broll.semanticEmphasis ?? []).length,
        hasHookTitle: Boolean(broll.hookTitle),
        timings: {...timings, total: Date.now() - startedAll},
        estimatedCostUsd: round(
          transcription.estimatedCostUsd +
            broll.estimatedCostUsd +
            layoutCostUsd +
            (contentProfile?.costUsd ?? 0) +
            (motion ? motion.geminiCostUsd + motion.claudeCostUsd : 0),
          5,
        ),
        warnings,
        editOutcomes,
        perStageCostUsd: broll.directorReport?.perStageCostUsd,
        perStageLatencyMs: broll.directorReport?.perStageLatencyMs,
        ...(motion
          ? {
              generatedGraphicCount: motion.generatedGraphics.length,
              costBreakdownUsd: {
                transcription: round(transcription.estimatedCostUsd, 6),
                gemini: round(broll.estimatedCostUsd + layoutCostUsd + (contentProfile?.costUsd ?? 0) + motion.geminiCostUsd, 6),
                geminiMotionDirector: round(motion.geminiCostUsd, 6),
                claude: round(motion.claudeCostUsd, 6),
              },
            }
          : {}),
      },
    };

    log.info(
      {
        blueprintId: blueprint.blueprintId,
        userId: input.userId,
        sourceBytes: download.bytes,
      sourceSec: blueprint.sourceDurationSec,
      outputSec: blueprint.outputDurationSec,
      removedSec: trim.removedSec,
      hook: blueprint.hookTitle,
      hookStyle: blueprint.hookStyle,
      hookAnchor: blueprint.hookAnchor,
      occupancy: occupancy.source,
      broll: blueprint.brollClips.length,
      overlays: blueprint.visualOverlays.length,
      insetReveals: (blueprint.insetReveals ?? []).length,
      motionGraphics: blueprint.motionGraphics.length,
      mediaContainers: blueprint.mediaContainers.length,
      splits: blueprint.stats.splitCount,
      transitions: blueprint.stats.transitionCount,
      costUsd: blueprint.stats.estimatedCostUsd,
        timings: blueprint.stats.timings,
      },
      'blueprint ready',
    );

    // WP7G: replayable cuts dump (words, cuts, counts, caption texts) so a real run becomes an offline fixture. Cuts profile, or CUTS_DEBUG=1.
    if (speechCutsOn || env.CUTS_DEBUG) {
      const dumped = writeCutsDebugDump({
        blueprintId: blueprint.blueprintId,
        editProfile: input.editProfile ?? 'legacy',
        sourceDurationSec: activeDurationSec,
        words: activeWords,
        trimExclusions: trim.trimExclusions,
        ...cutsDebugCounts,
        captionWords,
        warnings,
        ...(cutsAiDebug ? {aiKeepPlan: cutsAiDebug} : {}),
      });
      if (dumped) log.info({cutsDebugDump: dumped}, 'cuts debug dump written');
    }

    // Event-specific generated SFX (stages/audioDirector/production/eventSfx.ts): OFF unless AUDIO_DIRECTOR_SFX=1. Runs on the finished edit; the
    // generation transport is the AudioDirector one (createTransport: disabled unless enabled, never live in this build).
    if (eventSfxEnabled()) {
      const eventSfx = await attachEventSfx({
        blueprint,
        voice: productionVoice,
        voiceTrack: voiceTrackFromProbe(originalProbe.hasAudio),
        measureVoice: () => measureVoLufs({audioPath: audio.path, words: captionWords, segments: timeline.keepSegments, agentsDir: musicAgentsDir()}),
        videoId: musicVideoId,
        transport: () => createEventSfxTransport(process.env),
        publicRoot: eventSfxPublicRoot(),
        workDir: workspace.file('event-sfx'),
        lambdaRender: lambdaRenderConfigured(),
        maxUsd: eventSfxMaxUsd(process.env),
        live: eventSfxLiveOptions(process.env, musicVideoId),
        // Completion Sprint 1: AUDIO_DIRECTOR_SFX_PLACEMENT=pause_preonset places sounds only in measured pauses / before measured onsets (OFF by default).
        // Visual Event Sound Design: AUDIO_DIRECTOR_SFX_DESIGN=visual (implies pause_preonset), AUDIO_DIRECTOR_SFX_UNDER_SPEECH=onset_accent (both OFF by default).
        ...(resolveSfxPlacementPolicy(process.env) === 'speech_pause_preonset' || resolveSfxDesign(process.env) === 'visual'
          ? {
              placement: {
                policy: 'speech_pause_preonset' as const,
                measureVoiceActivity: () => measureVoiceActivity({audioPath: audio.path, segments: timeline.keepSegments, outputDurationSec: blueprint.outputDurationSec}),
                underSpeech: resolveSfxUnderSpeech(process.env),
                ...(resolveSfxDesign(process.env) === 'visual' ? {design: 'visual' as const} : {}),
              },
            }
          : {}),
        ...(eventSfxHostingEnabled(process.env) ? {lambdaStore: () => r2SfxObjectStore()} : {}),
      });
      warnings.push(...eventSfx.warnings);
      if (eventSfx.audioDesign) blueprint.audioDesign = eventSfx.audioDesign;
      if (eventSfx.report) log.info({videoId: musicVideoId, ...eventSfx.report, placements: eventSfx.report.placements.length}, 'sfx.event_generated');
    }

    // The last stage of a bed's lifecycle (spend log: requested -> paid -> downloaded; ledger: claimed -> resolved): logged from the FINAL blueprint, so it is only
    // reported when the bed is actually on it (a bed dropped for a non-public URL, or replaced later, is never reported). `source: pool` with a fallbackReason is a
    // fallback, never personalized generation.
    if (blueprint.audioDesign?.musicUrl) {
      const provenance = blueprint.audioDesign.musicProvenance;
      log.info({videoId: musicVideoId, source: provenance?.source ?? null, cacheKey: provenance?.cacheKey ?? null, costUsd: provenance?.costUsd ?? 0, fallbackReason: provenance?.fallbackReason ?? null, fallbackTier: provenance?.fallbackTier ?? null}, 'music.bed_attached');
    }
    observe(() => ({type: 'blueprint', blueprint}));
    // Phase 2.1 D: keep the final blueprint on disk for free re-renders. A write failure never fails analyze.
    try {
      const savedPath = await saveBlueprintForReplay({
        videoId: musicVideoId,
        sourceVideoPath: local ? resolveLocalMediaPath(input.videoUrl) : null,
        voLufs: blueprint.audioDesign?.voLufs ?? null,
        savedAt: new Date().toISOString(),
        blueprint,
      });
      log.info({videoId: musicVideoId, path: savedPath}, 'music.blueprint_saved');
    } catch (error) {
      log.warn({videoId: musicVideoId, reason: error instanceof Error ? error.message.slice(0, 300) : 'save'}, 'music.blueprint_save_failed');
    }
    return blueprint;
  });
}

function resolveLanguageCode(
  requested: LanguageCode,
  detected: string,
): Exclude<LanguageCode, 'auto'> {
  if (requested !== 'auto') {
    return requested;
  }
  const lang = detected.toLowerCase();
  if (lang.startsWith('hi') || lang.includes('hindi')) {
    return 'hi';
  }
  if (lang.startsWith('ne') || lang.includes('nepali')) {
    return 'ne';
  }
  if (lang.startsWith('ta') || lang.includes('tamil')) {
    return 'ta';
  }
  if (lang.startsWith('es') || lang.includes('spanish')) {
    return 'es';
  }
  return 'en';
}
