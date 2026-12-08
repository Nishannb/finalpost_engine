/**
 * Layered explainer asset requests (2026-12-07 P3): a large, varied, transcript-grounded ask through the EXISTING labeled-asset brief, never fabricated evidence, always skippable.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {applyLabeledAssetBindings, computeEditReadiness} from '../broll/labeledAssetBrief.ts';
import {assetRequestTarget, layeredExplainerAssetBrief, planLayeredAssetRequests, transcriptSections} from './layeredAssetRequests.ts';
import {script90sWords} from './fixtures/layeredExplainer90s.ts';

const ENGINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const p1Words = (): Array<{text: string; start: number; end: number}> =>
  JSON.parse(readFileSync(path.join(ENGINE, 'server/src/stages/subjectStage/fixtures/layeredP1Words.json'), 'utf8')).captionWords;

describe('the request volume follows the owner table', () => {
  it.each([[20, 8, 12], [30, 8, 12], [45, 12, 18], [75, 18, 25], [90, 18, 25], [120, 25, 35], [150, 25, 35]])('%i s -> %i-%i', (d, min, max) => {
    const t = assetRequestTarget(d, 0.5);
    expect([t.min, t.max]).toEqual([min, max]);
    expect(t.target).toBeGreaterThanOrEqual(min); expect(t.target).toBeLessThanOrEqual(max);
  });
  it('over 150 s starts at 30 and grows with length (capped at 45)', () => {
    expect(assetRequestTarget(180).min).toBe(30);
    expect(assetRequestTarget(600).max).toBe(45);
  });
});

describe('the 30.7 s P1 clip', () => {
  const plan = planLayeredAssetRequests({words: p1Words(), outputDurationSec: 30.76});
  it('30.76 s falls in the 30-60 s row: asks 12-18', () => {
    expect([plan.target.min, plan.target.max]).toEqual([12, 18]);
    expect(plan.totalAssets).toBeGreaterThanOrEqual(12);
    expect(plan.totalAssets).toBeLessThanOrEqual(18);
  });
  it('never asks a logo for a sentence-initial word or a role ("For", "YouTuber"); the YouTube logo once', () => {
    const logos = plan.requests.filter(r => r.category === 'logo').map(r => r.label);
    expect(logos).toEqual(['YouTube logo']);
  });
  it('asks for the analytics the narration names', () => {
    expect(plan.requests.some(r => r.category === 'analytics' && /retention|thumbnails|views/i.test(`${r.label} ${r.ask}`))).toBe(true);
  });
});

describe('the 90 s script', () => {
  const words = script90sWords();
  const {brief, plan} = layeredExplainerAssetBrief({words, outputDurationSec: 90});
  it('asks 18-25 assets', () => {
    expect(plan.totalAssets).toBeGreaterThanOrEqual(18);
    expect(plan.totalAssets).toBeLessThanOrEqual(25);
    expect(brief.slots).toHaveLength(plan.totalAssets);
  });
  it('is varied: at least 5 categories, none above 40 % of the asks', () => {
    const cats = Object.entries(plan.byCategory);
    expect(cats.length).toBeGreaterThanOrEqual(5);
    for (const [, n] of cats) expect(n!).toBeLessThanOrEqual(Math.ceil(0.4 * plan.totalAssets));
  });
  it('asks for what the story names: chats, the payment / QR screen, reviews or order screenshots', () => {
    const cats = new Set(plan.requests.map(r => r.category));
    expect(cats.has('chat')).toBe(true);
    expect(cats.has('transaction')).toBe(true);
  });
  it('every ask is specific and tied to a transcript section (no generic "upload some images")', () => {
    for (const r of plan.requests) {
      expect(r.ask).not.toMatch(/^upload some (images|photos)/i);
      expect(r.ask).toMatch(/\d:\d\d/);
      expect(r.section.text.length).toBeGreaterThan(10);
      expect(plan.sections.some(s => s.index === r.section.index)).toBe(true);
    }
  });
  it('every ask has a visual use, essential / optional, and the honesty fields', () => {
    for (const s of brief.slots) {
      expect(s.visualUse).toBeTruthy(); expect(typeof s.evidence).toBe('boolean'); expect(s.fallback).toBeTruthy();
      if (s.evidence && s.category !== 'app_interface' && s.category !== 'website') expect(s.fallback).toBe('none');
      expect(s.status).toBe('needed');
    }
    expect(brief.slots.some(s => s.required)).toBe(true);
    expect(brief.slots.some(s => !s.required)).toBe(true);
  });
  it('no duplicate asks and stable ids (the resume pass binds the same slots)', () => {
    expect(new Set(brief.slots.map(s => s.id)).size).toBe(brief.slots.length);
    expect(new Set(plan.requests.map(r => r.groupId)).size).toBe(plan.requests.length);
    expect(layeredExplainerAssetBrief({words, outputDurationSec: 90}).brief.slots.map(s => s.id)).toEqual(brief.slots.map(s => s.id));
  });
  it('the creator can skip anything and still continue (skip every required slot -> ready)', () => {
    expect(computeEditReadiness(brief).status).toBe('awaiting_assets');
    const skipped = applyLabeledAssetBindings(brief, brief.slots.filter(s => s.required).map(s => ({slotId: s.id, status: 'skipped' as const})), new Map());
    expect(computeEditReadiness(skipped).status).toBe('ready');
  });
  it('uploads and skips from the app are kept on the next pass', () => {
    const first = brief.slots[0]!, second = brief.slots[1]!;
    const bound = applyLabeledAssetBindings(brief, [{slotId: first.id, status: 'uploaded', userAssetId: 'ub_1'}, {slotId: second.id, status: 'skipped'}], new Map());
    const again = layeredExplainerAssetBrief({words, outputDurationSec: 90, prior: bound}).brief;
    expect(again.slots.find(s => s.id === first.id)).toMatchObject({status: 'uploaded', userAssetId: 'ub_1'});
    expect(again.slots.find(s => s.id === second.id)?.status).toBe('skipped');
  });
  it('sections cover the transcript in order', () => {
    const secs = transcriptSections(words);
    expect(secs[0]!.startSec).toBe(0);
    for (let i = 1; i < secs.length; i++) expect(secs[i]!.startSec).toBeGreaterThan(secs[i - 1]!.startSec);
  });
});

describe('wiring: existing brief / flag / app answer cap', () => {
  const src = (p: string) => readFileSync(path.join(ENGINE, 'server/src', p), 'utf8');
  it('analyze uses it only for a Subject Stage job with POLISH_LAYERED_EXPLAINER_ASSETS on (default off)', () => {
    expect(src('pipeline/analyzeVideo.ts')).toMatch(/flags\.layeredExplainerAssets && pipelineOwns\(editingPipeline, 'subject_stage'\)/);
    expect(src('config/env.ts')).toMatch(/POLISH_LAYERED_EXPLAINER_ASSETS: bool\(false\)/);
  });
  it('the app can answer every slot of the largest brief (bindings cap >= 45)', () => {
    expect(src('http/schemas.ts')).toMatch(/labeledAssetBindings: z\.array\(labeledAssetBindingSchema\)\.max\(48\)/);
  });
});
