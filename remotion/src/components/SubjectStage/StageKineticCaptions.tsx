/**
 * Layered explainer (P4): the SHARED kinetic typography engine's captions on the Subject Stage. Each region carries a spec solved by the Stage 1 Composer (server
 * stages/kinetic/composer/composeKinetic.ts) for that region's geometry; it is drawn by the SAME kinetic/KineticTrack as the standalone Kinetic style, inside the region (clipped
 * to it, so type can never spill onto a split-screen panel or a behind-speaker asset). Only the region active now draws (stageKineticRegionAt: never during a cutaway).
 */
import React from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {KineticTrack} from '../../kinetic/KineticTrack';
import type {RenderSpec} from '../../kinetic/spec';
import {stageKineticRegionAt, type StageKineticRegionLike, type StageLike} from './stageMotion';

export type StageKineticRegion = StageKineticRegionLike & {id: string; spec: RenderSpec};

export const StageKineticCaptions: React.FC<{stage: Omit<StageLike, 'kineticCaptions'> & {kineticCaptions?: readonly StageKineticRegion[]}}> = ({stage}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const r = stageKineticRegionAt(stage, frame / fps);
  if (!r) return null;
  return (
    <div style={{position: 'absolute', left: r.region.x, top: r.region.y, width: r.region.w, height: r.region.h, overflow: 'hidden', pointerEvents: 'none'}}>
      <KineticTrack spec={r.spec} layer="front" foreground={false} />
    </div>
  );
};
