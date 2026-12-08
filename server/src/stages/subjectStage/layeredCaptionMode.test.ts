/**
 * Layered explainer (2026-12-07 P3): Basic captions over EVERY frame of full-frame B-roll (the stage's cutaways), fades included, decided at the mode-selection level: the caption
 * mode and the cutaway picture are the same test (stageCutawayAt), and ShortVideo routes the template, its options, its direction and the design tokens through that one decision.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {stageCaptionModeAt, stageCutawayAt} from './stageMotion.ts';

const fps = 30;
const cut = (start: number, end: number) => ({start, end, assetUrl: 'staticFile:x.jpg', mediaKind: 'image', enter: 'fade', exit: 'fade'});
// two BACK-TO-BACK cutaways (7.02-9.30, 9.30-11.00) and a separate one (12.82-16.02)
const stage = {matteUrl: 'm.webm', spans: [], cutaways: [cut(7.02, 9.3), cut(9.3, 11), cut(12.82, 16.02)]};
const firstFrame = (sec: number) => Math.ceil(sec * fps - 1e-9);
const modeAtFrame = (f: number) => stageCaptionModeAt(stage, f / fps);

describe('Basic captions over full-frame B-roll', () => {
  it('the first frame of each B-roll is Basic, the frame before it is the edit style', () => {
    for (const c of [stage.cutaways[0]!, stage.cutaways[2]!]) {
      expect(modeAtFrame(firstFrame(c.start))).toBe('basic');
      expect(modeAtFrame(firstFrame(c.start) - 1)).toBe('edit');
    }
  });
  it('the last frame of each B-roll is Basic, the frame after it returns to the edit style', () => {
    for (const c of [stage.cutaways[1]!, stage.cutaways[2]!]) {
      expect(modeAtFrame(firstFrame(c.end) - 1)).toBe('basic');
      expect(modeAtFrame(firstFrame(c.end))).toBe('edit');
    }
  });
  it('every frame of the interval is Basic, including the 0.3 s fade-in and fade-out', () => {
    for (const c of stage.cutaways) for (let f = firstFrame(c.start); f < firstFrame(c.end); f += 1) expect(modeAtFrame(f)).toBe('basic');
    const c = stage.cutaways[2]!;
    for (let t = c.start; t < c.start + 0.3; t += 1 / fps) expect(stageCaptionModeAt(stage, t)).toBe('basic');
    for (let t = c.end - 0.3; t < c.end - 1e-9; t += 1 / fps) expect(stageCaptionModeAt(stage, t)).toBe('basic');
  });
  it('consecutive B-roll segments stay Basic across the seam (no edit-style frame between them)', () => {
    for (let f = firstFrame(7.02); f < firstFrame(11); f += 1) expect(modeAtFrame(f)).toBe('basic');
  });
  it('the caption mode and the cutaway picture agree on every frame of the video', () => {
    for (let f = 0; f < 20 * fps; f += 1) expect(modeAtFrame(f) === 'basic').toBe(Boolean(stageCutawayAt(stage, f / fps)));
  });
  it('no stage / no cutaways = the edit style everywhere', () => {
    expect(stageCaptionModeAt(undefined, 8)).toBe('edit');
    expect(stageCaptionModeAt({matteUrl: 'm.webm', spans: []}, 8)).toBe('edit');
  });
});

describe('ShortVideo routes every caption input through the one decision (source wiring)', () => {
  const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../remotion/src/ShortVideo.tsx'), 'utf8');
  it('the mode comes from stageCaptionModeAt for an owning stage', () => {
    expect(src).toMatch(/const stageCaptionMode = stageOwnsPictures \? stageCaptionModeAt\(blueprint\.subjectStage, timeSec\) : 'edit';/);
    expect(src).toMatch(/const stageCutawayNow = stageCaptionMode === 'basic';/);
  });
  it('template, options, direction and design tokens all switch on it (no inherited karaoke / North Star styling)', () => {
    expect(src).toMatch(/const captionTemplateId = stageCutawayNow \? 'basic'/);
    expect(src).toMatch(/customizationOptions=\{stageCutawayNow \? \{\} :/);
    expect(src).toMatch(/direction=\{stageCutawayNow \? \{position: captionLayout\.position, bottomFrac: captionLayout\.bottomFrac, template: 'basic'\} :/);
    expect(src).toMatch(/design=\{stageCutawayNow \? undefined : design\}/);
  });
  it('the cutaway picture is drawn by the same test (SubjectStageFront -> stageCutawayAt)', () => {
    const front = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../remotion/src/components/SubjectStage/SubjectStageFront.tsx'), 'utf8');
    expect(front).toMatch(/stageCutawayAt\(stage, t\)/);
  });
});
