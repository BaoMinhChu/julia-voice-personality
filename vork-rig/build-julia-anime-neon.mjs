// Neon's Vork v2 3D Anime Julia Motion Choreography (108 bones + 56 facial blendshapes)
import fs from "node:fs";
import path from "node:path";

const deg = (d) => +(d * Math.PI / 180).toFixed(4);
const eu = (x, y, z) => ({ euler: [deg(x), deg(y), deg(z)] });
const srgb = (hex) => {
  const n = parseInt(hex.replace("#", ""), 16);
  const toLin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return [+toLin((n >> 16) & 255).toFixed(4), +toLin((n >> 8) & 255).toFixed(4), +toLin(n & 255).toFixed(4)];
};

const HAIR_JOINTS = [
  "HairJoint-d5d1d361-46ed-4466-8faa-4bd115827f20",
  "HairJoint-6f5e8bc3-bcf6-4681-9e9f-6ccdb64829b4",
  "HairJoint-81fd50ca-aff0-4bdf-b03a-40e4112f57fd",
  "HairJoint-bc8615b0-3f7c-4a80-8184-d906475aa8fe",
  "HairJoint-5d8a5c7d-7c5a-4ba9-a68d-67d0f7850910",
  "HairJoint-1b7619a1-5ed2-4b11-ad37-5cee16440f0c",
  "HairJoint-3619f0c9-aa66-425f-add4-6d06e04d99bb",
  "HairJoint-f049e5c8-72ec-4f58-b0de-8e00969b338b",
];

function boneTrack(bone, keys) {
  return { path: ["nodes", "julia", "nodes", bone, "rotation"], keys: keys.map(([t, [x, y, z]]) => [t, eu(x, y, z)]) };
}
function morphTrack(idx, keys) {
  return { path: ["nodes", "julia", "nodes", "Face", "morph_weights", idx], keys };
}

export function buildAnimeScene(glbFile, opts = {}) {
  const bgHex = opts.bgHex || "#0B1324";
  const floorHex = opts.floorHex || "#070D1A";
  const keyCol = opts.keyColor || [1.0, 0.96, 0.92];
  const rimCol = opts.rimColor || [0.68, 0.84, 1.0];
  const fillCol = opts.fillColor || [0.85, 0.90, 1.0];
  const keyEnergy = opts.keyEnergy ?? 175;
  const rimEnergy = opts.rimEnergy ?? 360;
  const fillEnergy = opts.fillEnergy ?? 70;
  const envEnergy = opts.envEnergy ?? 0.09;

  const P = opts.poses || {
    idle: {
      spine: [1.5, 0, 1.2], chest: [2.0, 0, -1.0], head: [-2, 6, 4],
      lSh: [0, 0, 5], lUp: [6, -12, 72], lLo: [0, -28, 6], lHa: [0, 8, 6],
      rSh: [0, 0, -5], rUp: [6, 12, -72], rLo: [0, 28, -6], rHa: [0, -8, -6],
      joy: 0.22, fun: 0.18,
    },
    present: {
      spine: [2.5, -4, -1.5], chest: [3.0, -4, 1.0], head: [-3, -5, -4],
      lSh: [0, 0, 4], lUp: [8, -22, 66], lLo: [0, -58, 12], lHa: [0, 14, 10],
      rSh: [0, 6, -4], rUp: [-16, 44, -46], rLo: [0, 62, 16], rHa: [-14, -22, 12],
      joy: 0.34, fun: 0.25,
    },
    wave: {
      spine: [1.5, 4, -2.5], chest: [2.0, 5, -2.0], head: [-4, 7, -8],
      lSh: [0, 0, 5], lUp: [6, -14, 70], lLo: [0, -32, 8], lHa: [0, 10, 8],
      rSh: [0, 8, 8], rUp: [-12, 26, -12], rLo: [12, 28, 104], rHa: [0, 32, 14],
      joy: 0.62, fun: 0.42,
    },
  };

  const tracks = [
    // Breathing & torso sway
    boneTrack("J_Bip_C_Spine", [[0.0, P.idle.spine], [1.0, [P.idle.spine[0]+1.8, 1, -1.2]], [2.4, P.present.spine], [3.4, [P.present.spine[0]+1.5, -5, -2]], [4.5, P.wave.spine], [5.2, [P.wave.spine[0]+1.5, 3, -1.5]], [6.0, P.idle.spine]]),
    boneTrack("J_Bip_C_Chest", [[0.0, P.idle.chest], [0.9, [P.idle.chest[0]+2.2, 0, 1.0]], [1.8, P.idle.chest], [2.7, P.present.chest], [3.6, [P.present.chest[0]+2.0, -3, 0]], [4.6, P.wave.chest], [6.0, P.idle.chest]]),
    boneTrack("J_Bip_C_Neck", [[0.0, [1, 2, 1]], [1.2, [0, -2, 2]], [2.6, [2, -3, -2]], [4.6, [-2, 4, -3]], [6.0, [1, 2, 1]]]),
    boneTrack("J_Bip_C_Head", [[0.0, P.idle.head], [1.1, [-1, 2, 6]], [2.2, P.present.head], [2.8, [3, -6, -3]], [3.3, [-2, -4, -5]], [4.3, P.wave.head], [4.8, [-5, 9, -10]], [5.3, [-3, 5, -5]], [6.0, P.idle.head]]),

    // Subtle living eye gaze saccades
    boneTrack("J_Adj_L_FaceEye", [[0.0, [0, 0, 0]], [1.0, [1, 4, 0]], [2.2, [-1, -3, 0]], [3.5, [0, 2, 0]], [4.6, [1, -2, 0]], [6.0, [0, 0, 0]]]),
    boneTrack("J_Adj_R_FaceEye", [[0.0, [0, 0, 0]], [1.0, [1, 4, 0]], [2.2, [-1, -3, 0]], [3.5, [0, 2, 0]], [4.6, [1, -2, 0]], [6.0, [0, 0, 0]]]),

    // Arms & hands (Left & Right)
    boneTrack("J_Bip_L_Shoulder", [[0.0, P.idle.lSh], [2.6, P.present.lSh], [4.6, P.wave.lSh], [6.0, P.idle.lSh]]),
    boneTrack("J_Bip_L_UpperArm", [[0.0, P.idle.lUp], [1.6, P.idle.lUp], [2.4, P.present.lUp], [3.6, P.present.lUp], [4.3, P.wave.lUp], [5.3, P.wave.lUp], [6.0, P.idle.lUp]]),
    boneTrack("J_Bip_L_LowerArm", [[0.0, P.idle.lLo], [1.6, P.idle.lLo], [2.4, P.present.lLo], [3.6, P.present.lLo], [4.3, P.wave.lLo], [5.3, P.wave.lLo], [6.0, P.idle.lLo]]),
    boneTrack("J_Bip_L_Hand", [[0.0, P.idle.lHa], [2.6, P.present.lHa], [4.6, P.wave.lHa], [6.0, P.idle.lHa]]),

    boneTrack("J_Bip_R_Shoulder", [[0.0, P.idle.rSh], [1.6, P.idle.rSh], [2.4, P.present.rSh], [3.6, P.present.rSh], [4.2, P.wave.rSh], [5.3, P.wave.rSh], [6.0, P.idle.rSh]]),
    boneTrack("J_Bip_R_UpperArm", [[0.0, P.idle.rUp], [1.6, P.idle.rUp], [2.3, P.present.rUp], [3.5, [P.present.rUp[0]-3, P.present.rUp[1]+4, P.present.rUp[2]+3]], [4.2, P.wave.rUp], [4.6, [P.wave.rUp[0], P.wave.rUp[1], P.wave.rUp[2]+4]], [5.0, P.wave.rUp], [5.4, P.wave.rUp], [6.0, P.idle.rUp]]),
    boneTrack("J_Bip_R_LowerArm", [[0.0, P.idle.rLo], [1.6, P.idle.rLo], [2.3, P.present.rLo], [3.5, P.present.rLo], [4.2, P.wave.rLo], [4.55, [P.wave.rLo[0], P.wave.rLo[1]-6, P.wave.rLo[2]+10]], [4.9, [P.wave.rLo[0], P.wave.rLo[1]+6, P.wave.rLo[2]-10]], [5.25, [P.wave.rLo[0], P.wave.rLo[1]-5, P.wave.rLo[2]+8]], [6.0, P.idle.rLo]]),
    boneTrack("J_Bip_R_Hand", [[0.0, P.idle.rHa], [1.6, P.idle.rHa], [2.3, P.present.rHa], [3.5, P.present.rHa], [4.2, [0, -14, 18]], [4.55, [0, -14, -18]], [4.9, [0, -14, 18]], [5.25, [0, -14, -14]], [6.0, P.idle.rHa]]),

    // Articulated 10 fingers (relaxed curl in idle -> graceful open spread in present & wave)
    ...["Index", "Middle", "Ring", "Little"].flatMap((f, fi) => {
      const c = 18 + fi * 6;
      return [
        boneTrack(`J_Bip_L_${f}1`, [[0.0, [0, 0, c]], [2.5, [0, 0, c+6]], [4.6, [0, 0, c]], [6.0, [0, 0, c]]]),
        boneTrack(`J_Bip_L_${f}2`, [[0.0, [0, 0, c*0.9]], [6.0, [0, 0, c*0.9]]]),
        boneTrack(`J_Bip_R_${f}1`, [[0.0, [0, 0, -c]], [1.6, [0, 0, -c]], [2.4, [0, 0, -6]], [3.6, [0, 0, -8]], [4.3, [0, 0, -3]], [5.3, [0, 0, -4]], [6.0, [0, 0, -c]]]),
        boneTrack(`J_Bip_R_${f}2`, [[0.0, [0, 0, -c*0.9]], [1.6, [0, 0, -c*0.9]], [2.4, [0, 0, -5]], [4.5, [0, 0, -3]], [6.0, [0, 0, -c*0.9]]]),
      ];
    }),
    boneTrack("J_Bip_L_Thumb1", [[0.0, [10, 14, 12]], [6.0, [10, 14, 12]]]),
    boneTrack("J_Bip_R_Thumb1", [[0.0, [10, -14, -12]], [2.5, [4, -18, -4]], [4.6, [2, -20, -2]], [6.0, [10, -14, -12]]]),

    // Flowing anime hair physics sway (delayed spring phase!)
    ...HAIR_JOINTS.map((hj, idx) => {
      const s = idx % 2 === 0 ? 1 : -1;
      const amp = 4 + (idx % 3) * 2.5;
      return boneTrack(hj, [
        [0.0, [1, 0, s * 2]],
        [1.3, [2, 0, s * (amp + 2)]],
        [2.7, [-1, 0, -s * amp]],
        [4.5, [3, 0, s * (amp + 5)]],
        [5.1, [2, 0, -s * (amp + 3)]],
        [6.0, [1, 0, s * 2]],
      ]);
    }),

    // Facial Blendshapes: Blink (13), Joy (3), Fun (2), Speaking Vowels A(37), I(38), E(40), O(41)
    morphTrack("Blink", [[0.0, 0], [1.10, 0], [1.18, 1.0], [1.28, 0], [3.55, 0], [3.63, 1.0], [3.73, 0], [5.40, 0], [5.48, 1.0], [5.58, 0], [6.0, 0]]),
    morphTrack("Joy", [[0.0, P.idle.joy], [1.7, P.idle.joy], [2.4, P.present.joy], [3.7, P.present.joy], [4.3, P.wave.joy], [5.3, P.wave.joy], [6.0, P.idle.joy]]),
    morphTrack("Fun", [[0.0, P.idle.fun], [2.4, P.present.fun], [4.5, P.wave.fun], [6.0, P.idle.fun]]),
    morphTrack("A", [[0.0, 0], [2.0, 0], [2.25, 0.55], [2.5, 0.1], [2.8, 0.65], [3.05, 0.12], [3.4, 0.45], [3.75, 0], [4.4, 0.25], [4.8, 0.15], [5.2, 0], [6.0, 0]]),
    morphTrack("O", [[0.0, 0], [2.4, 0], [2.62, 0.48], [2.85, 0.05], [3.15, 0.52], [3.45, 0], [6.0, 0]]),
    morphTrack("E", [[0.0, 0], [2.1, 0.22], [2.95, 0.36], [3.55, 0.18], [3.9, 0], [6.0, 0]]),

    // Subtle cinematic anime portrait camera drift
    {
      path: ["nodes", "portrait_cam", "translation"],
      keys: [
        [0.0, opts.camIdle || [0.04, 1.33, 1.48]],
        [2.6, opts.camPresent || [0.14, 1.32, 1.56]],
        [4.6, opts.camWave || [0.08, 1.34, 1.66]],
        [6.0, opts.camIdle || [0.04, 1.33, 1.48]],
      ],
    },
    {
      path: ["nodes", "portrait_cam", "target"],
      keys: [
        [0.0, opts.tgtIdle || [0.0, 1.24, 0.0]],
        [2.6, opts.tgtPresent || [0.02, 1.22, 0.0]],
        [4.6, opts.tgtWave || [0.04, 1.25, 0.0]],
        [6.0, opts.tgtIdle || [0.0, 1.24, 0.0]],
      ],
    },
  ];

  return {
    version: 2,
    nodes: [
      { type: "mesh", name: "studio_floor", translation: [0, 0, 0], geometry: { std: "grid", size: [12, 12] }, materials: [{ inputs: { base_color: srgb(floorHex), specular_roughness: 0.35, base_metalness: 0.12 } }] },
      { type: "mesh", name: "studio_backdrop", translation: [0, 2.0, -2.2], geometry: { std: "box", size: [8.0, 5.0, 0.1] }, materials: [{ inputs: { base_color: srgb(bgHex), specular_roughness: 0.90, base_metalness: 0.02 } }] },
      { type: "asset", name: "julia", file: glbFile, translation: [0, 0, 0], rotation: { euler: [0, 3.14159265, 0] } },

      // 3-Point Anime Portrait Studio Lighting
      { type: "light", name: "key_softbox", shape: "rectangle", translation: opts.keyPos || [-1.3, 2.0, 2.3], target: [0, 1.32, 0], energy: keyEnergy, size: 1.6, size_y: 1.8, color: keyCol },
      { type: "light", name: "rim_astra", shape: "rectangle", translation: opts.rimPos || [1.4, 2.1, -1.2], target: [0, 1.38, 0], energy: rimEnergy, size: 1.4, size_y: 1.8, color: rimCol },
      { type: "light", name: "fill_soft", shape: "rectangle", translation: opts.fillPos || [1.9, 1.3, 2.0], target: [0, 1.28, 0], energy: fillEnergy, size: 1.8, color: fillCol },
      { type: "light", name: "env_studio", shape: "environment", energy: envEnergy, color: [0.34, 0.42, 0.62] },

      { type: "camera", name: "portrait_cam", translation: opts.camIdle || [0.04, 1.33, 1.48], target: opts.tgtIdle || [0.0, 1.24, 0.0] },
    ],
    animation: [{ name: "julia_anime_motion", loop: true, tracks }],
    render: { resolution: [768, 960], fps: 24, duration: 6.0 },
  };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}`) {
  const outDir = path.resolve(process.argv[2] || ".");
  const glb = process.argv[3] || "julia-anime-neon.glb";
  fs.mkdirSync(outDir, { recursive: true });
  const scene = buildAnimeScene(glb);
  fs.writeFileSync(path.join(outDir, "julia-anime-neon.json"), JSON.stringify(scene, null, 2) + "\n", "utf8");
  console.log("GENERATED NEON ANIME VORK SCENE OK");
}