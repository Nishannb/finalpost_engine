/**
 * 2026-12-08 Layered Explainer migration: the app keeps sending `style: kinetic_typography`; the engine decides which INTERNAL pipeline runs it.
 *
 *   kinetic_typography_old  the standalone Kinetic V2 pipeline (EDIT_STYLES.kinetic_typography, analysis style `kinetic_typography`), unchanged. Rollback target.
 *   layered_explainer       Subject Stage + layered assets + the SHARED kinetic caption engine (analysis style `subject_stage`, layered assets on for the job).
 *
 * The external contract (job.style, entitlement, the V1 gate) stays `kinetic_typography`; the resolved pipeline is persisted on the job (`pipelineRoute`) and reported.
 * A job without `pipelineRoute` (created before this release) is always kinetic_typography_old: its persisted plan is never reinterpreted.
 */
import type {EditStyleId} from './editStyles.ts';

export type InternalPipeline = 'kinetic_typography_old' | 'layered_explainer';
export const KINETIC_TYPOGRAPHY_OLD: InternalPipeline = 'kinetic_typography_old';
export const LAYERED_EXPLAINER: InternalPipeline = 'layered_explainer';

/** structured reasons a Layered Explainer job runs as kinetic_typography_old instead */
export type LayeredFallbackReason =
  | 'source_too_long'
  | 'source_probe_failed'
  | 'no_remote_matte_backend'
  | 'matte_unavailable'
  | 'subject_stage_skipped'
  | 'layered_composition_failed'
  | 'render_failed';

export type PipelineRoute = {
  /** what the app asked for (the external contract) */
  requestedStyle: 'kinetic_typography';
  /** what actually runs now */
  resolvedPipeline: InternalPipeline;
  /** why this pipeline was chosen at creation (`route:<mode>`) */
  decidedBy: string;
  decidedAt: string;
  /** set once when a Layered Explainer job was moved to kinetic_typography_old; a job falls back at most once */
  fallback?: {from: 'layered_explainer'; reason: LayeredFallbackReason; detail?: string; stage: 'pre_analysis' | 'analysis' | 'render'; at: string};
};

export type KineticRouteMode = 'kinetic_typography_old' | 'layered_explainer' | 'allowlist';

export function kineticRouteMode(raw: string | undefined): KineticRouteMode {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'layered_explainer' || v === 'allowlist' ? v : 'kinetic_typography_old';
}

function allowlisted(userId: string, raw: string | undefined): boolean {
  const ids = (raw ?? '').split(',').map(x => x.trim()).filter(Boolean);
  return ids.includes(userId.trim());
}

/** The route of a NEW job requesting `style`. Null for every style other than kinetic_typography (they are not routed). Pure. */
export function initialPipelineRoute(input: {style: EditStyleId | undefined; userId: string; mode: string | undefined; allowedUserIds: string | undefined; now: string}): PipelineRoute | null {
  if (input.style !== 'kinetic_typography') return null;
  const mode = kineticRouteMode(input.mode);
  const layered = mode === 'layered_explainer' || (mode === 'allowlist' && allowlisted(input.userId, input.allowedUserIds));
  return {requestedStyle: 'kinetic_typography', resolvedPipeline: layered ? LAYERED_EXPLAINER : KINETIC_TYPOGRAPHY_OLD, decidedBy: `route:${mode}`, decidedAt: input.now};
}

/** The analysis style + options a job runs with. A job without a route keeps its own style exactly as before. */
export function analysisStyleOf(job: {style?: EditStyleId; pipelineRoute?: PipelineRoute}): {style?: EditStyleId; layeredExplainer?: true} {
  if (job.pipelineRoute?.resolvedPipeline === LAYERED_EXPLAINER) return {style: 'subject_stage', layeredExplainer: true};
  return job.style ? {style: job.style} : {};
}

export function isLayeredJob(job: {pipelineRoute?: PipelineRoute}): boolean {
  return job.pipelineRoute?.resolvedPipeline === LAYERED_EXPLAINER;
}

/** Move a Layered Explainer route to kinetic_typography_old (once). Returns null when the job is not Layered or already fell back. Pure. */
export function fallBackRoute(route: PipelineRoute | undefined, f: {reason: LayeredFallbackReason; detail?: string; stage: NonNullable<PipelineRoute['fallback']>['stage']; now: string}): PipelineRoute | null {
  if (!route || route.resolvedPipeline !== LAYERED_EXPLAINER || route.fallback) return null;
  return {...route, resolvedPipeline: KINETIC_TYPOGRAPHY_OLD, fallback: {from: 'layered_explainer', reason: f.reason, ...(f.detail ? {detail: f.detail.slice(0, 160)} : {}), stage: f.stage, at: f.now}};
}

/** The style note that makes a fallback visible on the job (and in the app's style notes). */
export function fallbackNote(route: PipelineRoute | undefined): string | null {
  const f = route?.fallback;
  return f ? `pipeline_fallback:kinetic_typography_old:${f.reason}${f.detail ? `:${f.detail}` : ''}` : null;
}

/**
 * After a Layered Explainer analysis: the reason it cannot ship as Layered Explainer, or null when it can. A Subject Stage that did not run (no matte, matte
 * timeout / quality gate, too long, empty plan) or a layered composition that failed / produced no caption region is never shipped as a reduced edit.
 */
export function layeredAnalysisFailure(input: {degradedReasons?: readonly string[]; warnings?: readonly string[]}): {reason: LayeredFallbackReason; detail: string} | null {
  const skipped = (input.degradedReasons ?? []).find(r => r.startsWith('subject_stage_skipped:'));
  if (skipped) {
    const why = skipped.slice('subject_stage_skipped:'.length);
    return {reason: why.startsWith('matte') || why === 'no_matte_backend' || why === 'cpu_over_45s' ? 'matte_unavailable' : 'subject_stage_skipped', detail: why};
  }
  const w = input.warnings ?? [];
  const failed = w.find(x => x.startsWith('layered_explainer:failed:') || x.startsWith('layered_explainer:not_applied:'));
  if (failed) return {reason: 'layered_composition_failed', detail: failed.slice('layered_explainer:'.length)};
  if (!w.some(x => x.startsWith('layered_explainer:captions:'))) return {reason: 'layered_composition_failed', detail: 'no_layered_captions'};
  return null;
}
