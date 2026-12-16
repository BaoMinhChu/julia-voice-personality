import type { EggRigPhase, EmotionId, PersonGestureId } from "./index";

export type AnimeLookId = "sapphire" | "ivory";

export interface AnimeLookPreset {
  id: AnimeLookId;
  label: string;
  credit: string;
  bgHex: string;
  keyHex: string;
  keyIntensity: number;
  rimHex: string;
  rimIntensity: number;
  fillHex: string;
  fillIntensity: number;
  cardiganTint: [number, number, number];
  hairTint: [number, number, number];
  irisTint: [number, number, number];
}

export const ANIME_LOOK_PRESETS: Record<AnimeLookId, AnimeLookPreset> = {
  sapphire: {
    id: "sapphire",
    label: "Sapphire Directive (Astra 6.3)",
    credit: "gpt-6.3-astra art direction",
    bgHex: "#101b32",
    keyHex: "#ffebdc",
    keyIntensity: 1.55,
    rimHex: "#5aa0ff",
    rimIntensity: 2.3,
    fillHex: "#b8d0ff",
    fillIntensity: 0.72,
    cardiganTint: [0.36, 0.48, 0.76],
    hairTint: [0.58, 0.62, 0.86],
    irisTint: [0.68, 0.78, 1.0],
  },
  ivory: {
    id: "ivory",
    label: "Warm Ivory & Slate (Neon)",
    credit: "Neon studio direction",
    bgHex: "#0d1628",
    keyHex: "#fff2e6",
    keyIntensity: 1.65,
    rimHex: "#8ec5ff",
    rimIntensity: 1.9,
    fillHex: "#d6e2ff",
    fillIntensity: 0.78,
    cardiganTint: [0.98, 0.96, 0.93],
    hairTint: [0.92, 0.86, 0.90],
    irisTint: [1.0, 0.90, 0.84],
  },
};

export type Euler3 = [number, number, number];

export interface AnimeExpressions {
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
  blink: number;
  happy: number;
  relaxed: number;
  surprised: number;
  angry: number;
  sad: number;
}

export interface AnimeBoneTargets {
  spine: Euler3;
  chest: Euler3;
  neck: Euler3;
  head: Euler3;
  leftShoulder: Euler3;
  leftUpperArm: Euler3;
  leftLowerArm: Euler3;
  leftHand: Euler3;
  rightShoulder: Euler3;
  rightUpperArm: Euler3;
  rightLowerArm: Euler3;
  rightHand: Euler3;
  leftFingerCurl: number;
  rightFingerCurl: number;
}

export interface AnimeJuliaFrame {
  activePosture: PersonGestureId;
  expressions: AnimeExpressions;
  bones: AnimeBoneTargets;
  lookAtYawRad: number;
  lookAtPitchRad: number;
}

export interface AnimeFrameInput {
  emotion: EmotionId;
  phase: EggRigPhase;
  voiceLevel: number;
  timeSec: number;
  activeGesture?: { gesture: PersonGestureId; ageSec: number } | null;
}

const D = Math.PI / 180;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * Pure deterministic solver computing 3D VRM bone rotations + real-time Gemini
 * voice vowel lip-sync blendshapes + natural blinking & executive gestures.
 *
 * Coordinate convention matches VRM0 after `VRMUtils.rotateVRM0(vrm)`:
 * Character faces +Z, +Y up, left arm extends +X (after 180Y root flip in VRM0->VRM1
 * normalized humanoid rig: leftUpperArm -Z lowers arm, rightUpperArm +Z lowers arm!).
 */
export function computeAnimeJuliaFrame(input: AnimeFrameInput): AnimeJuliaFrame {
  const { emotion, phase, timeSec } = input;
  const lvl = clamp01(input.voiceLevel);
  const speaking = phase === "speaking";
  const listening = phase === "listening";
  const thinking = phase === "pre-dip" || phase === "latency-hold";

  // Resolve effective posture: explicit user gesture overrides phase-driven posture
  let posture: PersonGestureId = "idle";
  if (input.activeGesture) {
    posture = input.activeGesture.gesture;
  } else if (speaking) {
    posture = "present";
  } else if (listening) {
    posture = "nod";
  } else if (thinking) {
    posture = "hold";
  }

  // Smooth natural breathing & idle sway
  const breathe = Math.sin(timeSec * 1.45);
  const sway = Math.sin(timeSec * 0.72);

  // Realistic periodic blink (~every 3.8s, 0.16s quick close-open)
  const blinkCycle = timeSec % 3.8;
  let blink = 0;
  if (blinkCycle > 3.55 && blinkCycle < 3.71) {
    const u = (blinkCycle - 3.55) / 0.16;
    blink = Math.sin(u * Math.PI);
  }

  // Emotion -> VRM facial expression base
  let happy = 0.22;
  let relaxed = 0.16;
  let surprised = 0;
  let angry = 0;
  let sad = 0;
  switch (emotion) {
    case "warm":
      happy = 0.42;
      relaxed = 0.28;
      break;
    case "celebrating":
      happy = 0.68;
      relaxed = 0.26;
      surprised = 0.10;
      break;
    case "amused":
      happy = 0.50;
      relaxed = 0.22;
      surprised = 0.08;
      break;
    case "focused":
      happy = 0.12;
      relaxed = 0.10;
      break;
    case "alert":
      happy = 0.06;
      surprised = 0.24;
      angry = 0.12;
      break;
    case "concerned":
      happy = 0.05;
      sad = 0.28;
      break;
    case "composed":
    default:
      happy = 0.26;
      relaxed = 0.18;
      break;
  }
  if (posture === "wave") {
    happy = Math.max(happy, 0.65);
    relaxed = Math.max(relaxed, 0.32);
  }

  // Real-time Gemini voice lip-sync (multi-vowel viseme modulation driven by live PCM16 voiceLevel)
  const speechDrive = speaking ? Math.max(lvl, 0.22 + 0.28 * Math.abs(Math.sin(timeSec * 9.5))) : lvl > 0.04 ? lvl : 0;
  let aa = 0, ih = 0, ou = 0, ee = 0, oh = 0;
  if (speechDrive > 0.02) {
    const v1 = 0.5 + 0.5 * Math.sin(timeSec * 12.4);
    const v2 = 0.5 + 0.5 * Math.sin(timeSec * 8.3 + 1.4);
    const v3 = 0.5 + 0.5 * Math.cos(timeSec * 15.1 + 0.7);
    aa = clamp01(speechDrive * (0.45 + 0.45 * v1));
    oh = clamp01(speechDrive * (0.35 * v2));
    ee = clamp01(speechDrive * (0.32 * v3));
    ih = clamp01(speechDrive * (0.24 * (1 - v1)));
    ou = clamp01(speechDrive * (0.20 * (1 - v2)));
  }

  // Normalized VRM Humanoid bones (+Z forward, +Y up):
  // leftUpperArm Z = -68 deg lowers left arm; rightUpperArm Z = +68 deg lowers right arm!
  let spine: Euler3 = [breathe * 1.6 * D, sway * 2.2 * D, sway * 1.4 * D];
  let chest: Euler3 = [breathe * 2.2 * D, -sway * 1.6 * D, -sway * 1.0 * D];
  let neck: Euler3 = [(-1.5 + breathe * 1.0) * D, sway * 2.5 * D, sway * 1.2 * D];
  let head: Euler3 = [
    (-2.0 + Math.sin(timeSec * 1.1) * 2.2) * D,
    (Math.sin(timeSec * 0.62) * 5.0) * D,
    (Math.sin(timeSec * 0.48) * 3.2) * D,
  ];

  // Default poised lowered executive arms (VRM normalized humanoid: left Z=+70 lowers, right Z=-70 lowers!)
  let leftShoulder: Euler3 = [0, 0, 4 * D];
  let leftUpperArm: Euler3 = [4 * D, -10 * D, (72 - breathe * 1.8) * D];
  let leftLowerArm: Euler3 = [0, -24 * D, 6 * D];
  let leftHand: Euler3 = [0, 8 * D, 6 * D];

  let rightShoulder: Euler3 = [0, 0, -4 * D];
  let rightUpperArm: Euler3 = [4 * D, 10 * D, (-72 + breathe * 1.8) * D];
  let rightLowerArm: Euler3 = [0, 24 * D, -6 * D];
  let rightHand: Euler3 = [0, -8 * D, -6 * D];
  let leftFingerCurl = 0.34;
  let rightFingerCurl = 0.34;

  if (posture === "present") {
    // Expressive executive briefing pose (right arm gestures forward/open-palm synced to speech!)
    const talkBeat = Math.sin(timeSec * 4.2) * (0.4 + speechDrive * 0.8);
    spine = [2.2 * D, -4 * D, 1.5 * D];
    head = [(-2.5 + talkBeat * 3.5) * D, 4.5 * D, (-3.2 - talkBeat * 2.0) * D];
    leftUpperArm = [6 * D, -18 * D, 66 * D];
    leftLowerArm = [0, -54 * D, 10 * D];
    leftHand = [0, 14 * D, 8 * D];

    rightUpperArm = [(-14 - talkBeat * 5) * D, (42 + talkBeat * 6) * D, (-44 - talkBeat * 5) * D];
    rightLowerArm = [(-10 + talkBeat * 4) * D, (62 - talkBeat * 8) * D, (16 + talkBeat * 6) * D];
    rightHand = [(-14 + talkBeat * 6) * D, -18 * D, (12 - talkBeat * 5) * D];
    rightFingerCurl = 0.10;
  } else if (posture === "wave") {
    // Radiant friendly anime wave (right arm lifted cleanly beside shoulder + open waving hand in frame!)
    const w = Math.sin(timeSec * 8.2);
    spine = [1.5 * D, 4 * D, -2.5 * D];
    head = [-3.5 * D, 6 * D, (-7.5 - w * 2.0) * D];
    rightShoulder = [0, 6 * D, 8 * D];
    rightUpperArm = [-10 * D, 24 * D, (-12 + w * 3.5) * D];
    rightLowerArm = [8 * D, 26 * D, (104 - w * 11) * D];
    rightHand = [0, 26 * D, (12 - w * 18) * D];
    rightFingerCurl = 0.05;
  } else if (posture === "nod") {
    const n = Math.sin(timeSec * 6.5);
    head = [(6 + n * 10) * D, 2 * D, -2 * D];
    neck = [(3 + n * 4) * D, 0, 0];
  } else if (posture === "hold") {
    spine = [1.5 * D, 3 * D, 1.5 * D];
    head = [-2 * D, 6 * D, 4.5 * D];
    rightUpperArm = [-16 * D, 34 * D, -52 * D];
    rightLowerArm = [-12 * D, 82 * D, 24 * D];
    rightHand = [-10 * D, -14 * D, 10 * D];
    rightFingerCurl = 0.22;
  } else if (posture === "dry-wit") {
    spine = [2 * D, -4 * D, 2 * D];
    head = [-2 * D, -8 * D, 8 * D];
    happy = Math.max(happy, 0.36);
    rightUpperArm = [-10 * D, 26 * D, -56 * D];
    rightLowerArm = [-8 * D, 68 * D, 14 * D];
    rightFingerCurl = 0.18;
  }

  // Subtle living eye gaze saccades
  const lookAtYawRad = Math.sin(timeSec * 0.85) * 4.5 * D;
  const lookAtPitchRad = Math.cos(timeSec * 0.65) * 2.5 * D;

  return {
    activePosture: posture,
    expressions: { aa, ih, ou, ee, oh, blink, happy, relaxed, surprised, angry, sad },
    bones: {
      spine,
      chest,
      neck,
      head,
      leftShoulder,
      leftUpperArm,
      leftLowerArm,
      leftHand,
      rightShoulder,
      rightUpperArm,
      rightLowerArm,
      rightHand,
      leftFingerCurl,
      rightFingerCurl,
    },
    lookAtYawRad,
    lookAtPitchRad,
  };
}