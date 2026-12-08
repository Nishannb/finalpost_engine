/**
 * P1 layered explainer (2026-12-07, experimental): the `layered` Subject Stage design. Drawn by SubjectStageTrack in the BEHIND layer (above the speaker footage, below the
 * RVM person), so the person is always in front of every element.
 *
 * Each element is an EXISTING motion template rendered at its native design size (1080x1920) inside its own Sequence (the template reads its clock from it), cropped to the part
 * that holds its content and scaled into the element's rect. Container motion (enter / exit) and annotation marks (ring / cross) sit on top. No template is modified except the
 * opt-in `transparentGround` of ProductDeviceFrame.
 */
import React from 'react';
import {Sequence, useCurrentFrame, useVideoConfig} from 'remotion';

import type {SubjectStageSpan} from '../../blueprintSchema';
import {MOVE_IN_OUT, eased} from '../../lib/craftTiming';
import {resolveMediaSrc} from '../../lib/mediaSrc';
import {templateScale} from '../../lib/motionTemplateTiming';
import {ChatConversationBubbles} from '../../motion/compositions/templates/ChatConversationBubbles';
import {DEVICE_FRAME_BASE_SEC, ProductDeviceFrame} from '../../motion/compositions/templates/ProductDeviceFrame';
import {PhotoKenBurns} from '../../motion/compositions/templates/PhotoKenBurns';
import {PhotoStackReveal} from '../../motion/compositions/templates/PhotoStackReveal';

type LayeredDesign = Extract<NonNullable<SubjectStageSpan['design']>, {kind: 'layered'}>;
type LayeredElement = LayeredDesign['elements'][number];

const ENTER_FRAMES = 10;
const EXIT_FRAMES = 8;
/**
 * P1 defect fix: a template's beat is longer than the element by this much, so the template's OWN exit (e.g. Ken Burns fades its photo in the last ~0.25 s of its beat) falls
 * after the element has left. The element's container exit is the only exit on screen (P1 showed the payoff ✕ on a black card for ~0.6 s).
 */
const TEMPLATE_HOLD_SEC = 1;
const easeOut = (u: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, u)), 3);
const src = (v: unknown) => (typeof v === 'string' && v ? resolveMediaSrc(v) : undefined);

/** the template, at its native design size; `dur` = the element's length in frames (the template's beat length) */
const Template: React.FC<{el: LayeredElement; dur: number}> = ({el, dur}) => {
  const {w, h} = el.design;
  const p = el.props as Record<string, unknown>;
  if (el.template === 'photo_ken_burns') return <PhotoKenBurns width={w} height={h} imageSrc={src(p.imageSrc)} zoomTo={typeof p.zoomTo === 'number' ? p.zoomTo : 1.12} accent={p.accent as string | undefined} durationInFrames={dur} {...(p.accentBar === false ? {accentBar: false} : {})} />;
  if (el.template === 'photo_stack_reveal') return <PhotoStackReveal width={w} height={h} imageUrls={Array.isArray(p.imageUrls) ? p.imageUrls.map(u => src(u) ?? '') : []} durationInFrames={dur} />;
  if (el.template === 'device_frame') return <ProductDeviceFrame width={w} height={h} imageSrc={src(p.imageSrc)} device="phone" accent={p.accent as string | undefined} transparentGround durationInFrames={dur} />;
  return <ChatConversationBubbles width={w} height={h} messages={Array.isArray(p.messages) ? (p.messages as never) : undefined} accent={p.accent as string | undefined} durationInFrames={dur} />;
};

/** the vertical drift (design px) of a ProductDeviceFrame screenshot at this frame of its beat (the template's own moveInOut scroll: -6 % of the image height) */
function deviceScrollPx(frame: number, dur: number, fps: number, imageHeightDesignPx: number): number {
  const durSec = dur / fps;
  const t = frame / fps / templateScale(durSec, DEVICE_FRAME_BASE_SEC);
  const scroll = eased(MOVE_IN_OUT, t, 0.6, Math.max(1, durSec - 1.2));
  return -scroll * 0.06 * imageHeightDesignPx;
}

const Mark: React.FC<{mark: LayeredElement['marks'][number]; el: LayeredElement; rectW: number; rectH: number; scale: number; dur: number; lead: number}> = ({mark, el, rectW, rectH, scale, dur, lead}) => {
  const frame = useCurrentFrame(); // element-local (inside the element's Sequence)
  const {fps} = useVideoConfig();
  const local = frame - Math.round((mark.at - el.start) * fps);
  if (local < 0) return null;
  const pop = easeOut(local / 6) * (local < 6 ? 1 + 0.15 * Math.sin((local / 6) * Math.PI) : 1);
  const p = el.props as Record<string, unknown>;
  const drift = mark.followsDeviceScroll && typeof p.imageHeightDesignPx === 'number' ? deviceScrollPx(frame + lead, dur, fps, p.imageHeightDesignPx) * scale : 0;
  const size = mark.size * rectW;
  const cx = mark.x * rectW, cy = mark.y * rectH + drift;
  const stroke = Math.max(6, size * 0.09);
  return (
    <div style={{position: 'absolute', left: cx - size / 2, top: cy - size / 2, width: size, height: size, transform: `scale(${pop})`, opacity: Math.min(1, local / 3)}}>
      {mark.kind === 'ring' ? (
        <div style={{position: 'absolute', inset: 0, borderRadius: '50%', border: `${stroke}px solid ${mark.color}`, boxShadow: '0 0 0 3px rgba(255,255,255,0.85)'}} />
      ) : (
        [45, -45].map(r => <div key={r} style={{position: 'absolute', left: -size * 0.05, top: size / 2 - stroke, width: size * 1.1, height: stroke * 2, borderRadius: stroke, backgroundColor: mark.color, transform: `rotate(${r}deg)`, boxShadow: '0 0 0 4px rgba(255,255,255,0.9)'}} />)
      )}
    </div>
  );
};

const Element: React.FC<{el: LayeredElement; width: number; height: number; dur: number; opacity: number}> = ({el, width, height, dur, opacity: depthOpacity}) => {
  const {fps} = useVideoConfig();
  // the template's clock: started `leadSec` early (hides a blank lead-in) and held past the element's end (its own exit never shows)
  const lead = Math.round((el.leadSec ?? 0) * fps);
  const beat = lead + dur + Math.round(TEMPLATE_HOLD_SEC * fps);
  const frame = useCurrentFrame(); // element-local
  const rx = el.rect.x * width, ry = el.rect.y * height, rw = el.rect.w * width, rh = el.rect.h * height;
  const scale = rw / el.crop.w;
  const enter = easeOut(frame / ENTER_FRAMES);
  const exit = easeOut((frame - (dur - EXIT_FRAMES)) / EXIT_FRAMES);
  let dx = 0, dy = 0, s = 1;
  if (el.enter === 'slide_left') dx -= (1 - enter) * rw * 0.35;
  if (el.enter === 'slide_right') dx += (1 - enter) * rw * 0.35;
  if (el.enter === 'rise') dy += (1 - enter) * rh * 0.12;
  if (el.enter === 'scale_in') s *= 0.86 + 0.14 * enter;
  if (el.exit === 'slide_left') dx -= exit * rw * 0.3;
  if (el.exit === 'slide_right') dx += exit * rw * 0.3;
  if (el.exit === 'sink') dy += exit * rh * 0.1;
  // the recessed-plane treatment: every behind asset at the design's assetOpacity (the person is never dimmed)
  const opacity = enter * (1 - exit) * depthOpacity;
  return (
    <div style={{position: 'absolute', left: rx, top: ry, width: rw, height: rh, opacity, transform: `translate(${dx}px, ${dy}px) scale(${s}) rotate(${el.tiltDeg}deg)`, transformOrigin: '50% 50%'}}>
      <div style={{position: 'absolute', inset: 0, overflow: 'hidden', borderRadius: el.cornerPx, boxShadow: el.shadow ? '0 18px 48px rgba(0,0,0,0.38)' : undefined}}>
        <div style={{position: 'absolute', left: 0, top: 0, width: el.design.w, height: el.design.h, transform: `translate(${-el.crop.x * scale}px, ${-el.crop.y * scale}px) scale(${scale})`, transformOrigin: '0 0'}}>
          <Sequence from={-lead} durationInFrames={beat} layout="none">
            <Template el={el} dur={beat} />
          </Sequence>
        </div>
      </div>
      {el.marks.map((m, i) => <Mark key={i} mark={m} el={el} rectW={rw} rectH={rh} scale={scale} dur={beat} lead={lead} />)}
    </div>
  );
};

export const LayeredComposition: React.FC<{design: LayeredDesign; width: number; height: number}> = ({design, width, height}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {design.elements.map(el => {
        const from = Math.round(el.start * fps);
        const dur = Math.max(1, Math.round(el.end * fps) - from);
        return (
          <Sequence key={el.id} from={from} durationInFrames={dur} layout="none">
            <Element el={el} width={width} height={height} dur={dur} opacity={design.depth?.assetOpacity ?? 1} />
          </Sequence>
        );
      })}
    </>
  );
};
