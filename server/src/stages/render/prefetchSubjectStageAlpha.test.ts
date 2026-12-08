/**
 * Regression (2026-12-07, P1 layered explainer): the render prefetch must keep the Subject Stage person cutout as the alpha WebM it is. It used to normalise it like ordinary
 * footage (H.264 .mp4: alpha stripped, renamed), so the stage judged the matte unusable (`usableMatteUrl` needs .webm / .mov) and silently rendered the plain footage.
 * Real files, local ffmpeg only.
 */
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import {prefetchBlueprintMedia} from './prefetchAssets.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'prefetch-alpha-'));
afterAll(() => rmSync(dir, {recursive: true, force: true}));
const ff = (...a: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]);
const probe = (f: string) => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name:stream_tags=alpha_mode', '-of', 'compact', f], {encoding: 'utf8'});

describe('prefetch keeps the Subject Stage cutout as an alpha WebM', () => {
  it('matteUrl stays .webm with alpha (the plate is still normalised)', async () => {
    const plate = path.join(dir, 'plate.mp4'), matte = path.join(dir, 'person.webm');
    ff('-f', 'lavfi', '-i', 'color=c=gray:s=64x112:d=0.4:r=30', '-pix_fmt', 'yuv420p', plate);
    ff('-f', 'lavfi', '-i', 'color=c=red@0.5:s=64x112:d=0.4:r=30,format=yuva420p', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', matte);
    const out = path.join(dir, 'prefetch');
    const bp = {videoUrl: plate, brollClips: [], depthOverlays: [], behindSubjectTexts: [], insetReveals: [], visualOverlays: [], generatedGraphics: [], keepSegments: [{sourceStart: 0, sourceEnd: 0.4, outputStart: 0}],
      subjectStage: {version: 1, styleId: 'subject_stage', matteUrl: matte, bg: {blurPx: 0, dimPct: 0}, spans: [{start: 0, end: 0.4, stage: 'S2', motion: {kind: 'none'}, enter: 'hard_cut'}], accents: []}};
    const res = await prefetchBlueprintMedia(bp as never, out, '/prefetch/t') as unknown as {subjectStage: {matteUrl: string; matteMissing?: boolean}};
    expect(res.subjectStage.matteMissing).toBeUndefined();
    expect(res.subjectStage.matteUrl).toMatch(/\.webm$/);
    const local = path.join(out, path.basename(res.subjectStage.matteUrl));
    expect(probe(local)).toMatch(/vp9.*alpha_mode=1/s);
  }, 60_000);
});
