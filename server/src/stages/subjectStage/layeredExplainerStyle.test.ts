/**
 * Layered explainer style (2026-12-07, experimental): the speaker frame (push-in / split window), the chat crop that follows the template's word wrap (P1 defect), the stack key
 * content clipped to its crop, and the person silhouette as framed on screen. Pure.
 */
import {describe, expect, it} from 'vitest';
import {SPEAKER_FRAME_IDENTITY, speakerFrameAt, speakerFramePoint} from './stageMotion.ts';
import {chatRows, chatWrapLines, framedSilhouette, keyRects, STACK_CARDS, DESIGN} from './layeredComposition.ts';

const split = {start: 10, end: 16, box: {x: 0, y: 0.44, w: 1, h: 0.56}, scale: 1, fx: 0.5, fy: 0.54, transitionSec: 0.7};

describe('speakerFrameAt', () => {
  it('is the identity outside every frame (old blueprints unchanged)', () => {
    expect(speakerFrameAt(undefined, 3)).toEqual(SPEAKER_FRAME_IDENTITY);
    expect(speakerFrameAt([split], 9.99)).toEqual(SPEAKER_FRAME_IDENTITY);
    expect(speakerFrameAt([split], 16)).toEqual(SPEAKER_FRAME_IDENTITY);
  });
  it('eases in, holds, eases out with no jump', () => {
    expect(speakerFrameAt([split], 13).progress).toBe(1);
    expect(speakerFrameAt([split], 13).box.y).toBeCloseTo(0.44);
    const mid = speakerFrameAt([split], 10.35);
    expect(mid.progress).toBeCloseTo(0.5, 5);
    // continuity: no frame-to-frame jump beyond the cubic ease's peak speed (3x the average speed of the 0.7 s move), and the first / last steps are tiny
    const avg = 0.44 / (0.7 * 30);
    let prev = speakerFrameAt([split], 9.9).box.y;
    for (let f = 298; f < 485; f += 1) { const y = speakerFrameAt([split], f / 30).box.y; expect(Math.abs(y - prev)).toBeLessThanOrEqual(avg * 3.01); prev = y; }
    expect(speakerFrameAt([split], 10 + 1 / 30).box.y).toBeLessThan(0.002);
  });
  it('a short frame never overshoots (transition capped at half its length)', () => {
    const s = speakerFrameAt([{...split, end: 10.6}], 10.3);
    expect(s.progress).toBeCloseTo(1, 5);
  });
  it('maps footage points into the window', () => {
    const p = speakerFramePoint(speakerFrameAt([split], 13), 540, 560, 1080, 1920);
    expect(p.inside).toBe(true);
    expect(p.y).toBeGreaterThan(0.44 * 1920);
  });
});

describe('chat crop follows the template word wrap (P1 defect: clipped third bubble)', () => {
  it('wraps like the template', () => {
    expect(chatWrapLines('a b', 6)).toBe(1);
    expect(chatWrapLines('aaaa bbbb cccc', 6)).toBe(3);
  });
  it('a wrapped first message pushes the later rows down', () => {
    const rows = chatRows([{side: 'left', text: 'What made it successful?'}, {side: 'right', text: 'The thumbnail.'}, {side: 'left', text: 'And the retention.'}]);
    const single = chatRows(3);
    expect(rows[0]!.h).toBeGreaterThan(single[0]!.h * 1.4);
    expect(rows[2]!.y).toBeGreaterThan(single[2]!.y + 40);
  });
});

describe('stack key content is clipped to the crop', () => {
  it('a crop of two cards gives two key rects', () => {
    const crop = {x: STACK_CARDS[0]!.x - 20, y: STACK_CARDS[0]!.y - 20, w: STACK_CARDS[0]!.w + 40, h: STACK_CARDS[1]!.y + STACK_CARDS[1]!.h + 20 - (STACK_CARDS[0]!.y - 20)};
    const el = {id: 's', template: 'photo_stack_reveal' as const, start: 0, end: 2, rect: {x: 0.2, y: 0.02, w: 0.6, h: 0.4}, design: {...DESIGN}, crop, enter: 'fade' as const, exit: 'fade' as const, tiltDeg: 0, cornerPx: 0, shadow: false, props: {}, marks: []};
    expect(keyRects(el, {w: 1080, h: 1920})).toHaveLength(2);
  });
});

describe('framedSilhouette', () => {
  const sil = {rowStep: 8, frames: [Array.from({length: 240}, (_, r) => (r * 8 >= 560 ? [300, 780] as [number, number] : null))]};
  it('no speaker frames = unchanged', () => { expect(framedSilhouette(sil, undefined, 30, {w: 1080, h: 1920})).toBe(sil); });
  it('in a split window there is no person above the seam', () => {
    const out = framedSilhouette(sil, [{...split, start: 0, end: 6}], 30, {w: 1080, h: 1920}).frames[0]!;
    // frame 0 is the start of the ease-in: identity
    expect(out).toBe(sil.frames[0]);
    const held = framedSilhouette({rowStep: 8, frames: Array.from({length: 60}, () => sil.frames[0]!)}, [{...split, start: 0, end: 6}], 30, {w: 1080, h: 1920}).frames[45]!;
    expect(held.slice(0, Math.floor(0.44 * 1920 / 8)).every(r => r === null)).toBe(true);
    expect(held.some(r => r !== null)).toBe(true);
  });
});

describe('speakerFrameOffset keeps the window covered (P2 render: a push-in left a black band at the top)', () => {
  it('a push-in focused high is clamped to the top edge', async () => {
    const {speakerFrameOffset} = await import('./stageMotion.ts');
    const s = speakerFrameAt([{start: 0, end: 10, box: {x: 0, y: 0, w: 1, h: 1}, scale: 1.1, fx: 0.5, fy: 0.4, transitionSec: 1}], 5);
    const {tx, ty} = speakerFrameOffset(s, 1080, 1920);
    expect(ty).toBeLessThanOrEqual(0);
    expect(ty + 1920 * 1.1).toBeGreaterThanOrEqual(1920);
    expect(tx).toBeCloseTo((1080 - 1080 * 1.1) / 2, 5);
  });
  it('every frame of every ease keeps the footage covering the window', async () => {
    const {speakerFrameOffset} = await import('./stageMotion.ts');
    for (const f of [{start: 0, end: 4, box: {x: 0, y: 0, w: 1, h: 1}, scale: 1.12, fx: 0.5, fy: 0.42, transitionSec: 0.8}, {...split, start: 0, end: 4}]) {
      for (let k = 0; k < 120; k += 1) {
        const s = speakerFrameAt([f], k / 30), {tx, ty} = speakerFrameOffset(s, 1080, 1920);
        if (s.progress <= 0) continue;
        expect(ty).toBeLessThanOrEqual(1e-6); expect(ty + 1920 * s.scale).toBeGreaterThanOrEqual(s.box.h * 1920 - 1e-6);
        expect(tx).toBeLessThanOrEqual(1e-6); expect(tx + 1080 * s.scale).toBeGreaterThanOrEqual(s.box.w * 1080 - 1e-6);
      }
    }
  });
});

describe('room level (P3): constant behind the person, never on the person', () => {
  it('identity / absent = no filter and the cutout is drawn only where spans need it (old blueprints unchanged)', async () => {
    const {stageRoomFilter, stageCompositing, stageForegroundAt} = await import('./stageMotion.ts');
    expect(stageRoomFilter(undefined)).toBeUndefined();
    expect(stageRoomFilter({room: {brightness: 1, saturate: 1}})).toBeUndefined();
    const st = {matteUrl: 'p.webm', spans: [{start: 5, end: 8, stage: 'S2' as const, design: {kind: 'layered' as const}}]};
    const c = stageCompositing(st as never);
    expect(stageForegroundAt(c, 2)).toBe(false);
    expect(stageForegroundAt(c, 6)).toBe(true);
  });
  it('with a room level the person is drawn over the whole run and the room filter is constant (no pumping between spans)', async () => {
    const {stageRoomFilter, stageCompositing, stageForegroundAt, stageBackdropFilterAt} = await import('./stageMotion.ts');
    const st = {matteUrl: 'p.webm', room: {brightness: 0.82}, spans: [{start: 5, end: 8, stage: 'S2' as const, design: {kind: 'layered' as const}}]};
    expect(stageRoomFilter(st)).toBe('brightness(0.82)');
    const c = stageCompositing(st as never);
    for (const t of [0, 2, 6, 9, 120]) { expect(stageForegroundAt(c, t)).toBe(true); expect(stageBackdropFilterAt(st as never, t)).toBe('brightness(0.82)'); }
  });
  it('the room level respects measured matte gaps (no person = no room treatment there, never a dimmed person)', async () => {
    const {stageCompositing, stageForegroundAt} = await import('./stageMotion.ts');
    const c = stageCompositing({matteUrl: 'p.webm', room: {brightness: 0.82}, spans: [{start: 5, end: 8, stage: 'S2', design: {kind: 'layered'}}], matteIntervals: [{start: 0, end: 10}]} as never);
    expect(stageForegroundAt(c, 9)).toBe(true);
    expect(stageForegroundAt(c, 11)).toBe(false);
  });
  it('defaults: assets 0.97, room 0.82', async () => {
    const {LAYERED_DEPTH_DEFAULT, LAYERED_ROOM_DEFAULT} = await import('./layeredComposition.ts');
    expect(LAYERED_DEPTH_DEFAULT.assetOpacity).toBe(0.97);
    expect(LAYERED_ROOM_DEFAULT.brightness).toBe(0.82);
  });
});
