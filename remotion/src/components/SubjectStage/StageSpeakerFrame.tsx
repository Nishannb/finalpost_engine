/**
 * Layered explainer (experimental): the speaker frame (subjectStage.speakerFrames) applied to a speaker layer — the footage AND the person cutout get the same window, scale and
 * focus, so the cutout stays aligned with the footage it was cut from. Identity state = the children unchanged (old blueprints render exactly as before).
 */
import React from 'react';
import {AbsoluteFill, useVideoConfig} from 'remotion';

import {speakerFrameOffset, type SpeakerFrameState} from './stageMotion';

export const StageSpeakerFrame: React.FC<{state: SpeakerFrameState; children: React.ReactNode}> = ({state, children}) => {
  const {width: W, height: H} = useVideoConfig();
  if (state.progress <= 0) return <>{children}</>;
  const bx = state.box.x * W, by = state.box.y * H, bw = state.box.w * W, bh = state.box.h * H;
  const {tx, ty} = speakerFrameOffset(state, W, H);
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <div style={{position: 'absolute', left: bx, top: by, width: bw, height: bh, overflow: 'hidden', borderRadius: state.radius}}>
        <div style={{position: 'absolute', left: 0, top: 0, width: W, height: H, transform: `translate(${tx}px, ${ty}px) scale(${state.scale})`, transformOrigin: '0 0'}}>{children}</div>
      </div>
    </AbsoluteFill>
  );
};
