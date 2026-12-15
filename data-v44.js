/* CKOO AI OFFICE · v4.4 — unified depth compositing for actors and doors.
   Adds the Cycles-rendered scene depth map and compositor settings on top of v4.3. */
(function () {
  'use strict';
  const C = window.CKOO;
  const V = C && C.v4;
  if (!V) return;

  V.version = 'v4.4';

  // Crowd motion: characters are ~0.6-0.8 m wide at scene scale, so the old
  // 0.31 m personal space made bodies overlap.  Dynamic replanning replaces
  // the old 0.15 m "ghost through" fallback.
  V.motion = {
    separation: 0.62,
    minSeparation: 0.56,
    dynamicClearance: 0.68,
    // A seated colleague leaves a smaller footprint for someone squeezing past
    // to an inner chair; standing/walking colleagues still keep 0.62 m.
    seatedPassClearance: 0.45,
    dynamicReplanAfter: 0.75,
    dynamicReplanCooldown: 1.25,
  };

  // The depth image is a 16-bit linear camera-Z render encoded into R/G bytes
  // (R = high byte, G = low byte) to survive WebGL1 without float textures.
  // Depth range: 30 m..60 m from the HeroCam.
  V.depthCompositor = {
    depthSrc: 'assets/v44/v44-depth.png',
    depthNear: 30,
    depthFar: 60,
    // Camera-space Z = -cameraScale * (P[2] · worldPoint). Calibrated against
    // Blender's world_to_camera_view for the HeroCam.
    cameraScale: 0.61566142,
    // Actors are treated as slightly closer than their root plane. This keeps
    // feet/contact pixels visible where the local floor depth is almost equal.
    actorBias: 0.22,
    canvasWidth: 3200,
    canvasHeight: 1800,
    shadow: true,
    shadowWidth: 0.083,
    shadowHeight: 0.029,
    shadowOffsetU: -0.006,
    shadowOffsetV: 0.0015,
    shadowOpacity: 0.48,
    // GPU texture cache budget (RGBA source bytes). Pinned current-mode sprites
    // are never evicted.
    textureBudgetMB: 256,
  };
})();
