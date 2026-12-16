// Generates Vork v2 3D scenes for Julia Astra Executive Assistant Person Figure Rig
// (navy/slate/cream business casual, sculpted face/eyes/brows/mouth, smooth 3D hair, hierarchical skeleton + 10 fingers).
// Zero external dependencies (Node 22+ ESM).
import fs from "node:fs";
import path from "node:path";

const srgb = (hex) => {
  const n = parseInt(hex.replace("#", ""), 16);
  const toLin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [
    +toLin((n >> 16) & 255).toFixed(4),
    +toLin((n >> 8) & 255).toFixed(4),
    +toLin(n & 255).toFixed(4),
  ];
};

const deg = (d) => +(d * Math.PI / 180).toFixed(4);

// Smooth cubic Catmull-Rom subdivision for sleek organic curves
function smoothPath(ctrl, subs = 4) {
  const out = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)];
    const p1 = ctrl[i];
    const p2 = ctrl[i + 1];
    const p3 = ctrl[Math.min(ctrl.length - 1, i + 2)];
    for (let s = 0; s < subs; s++) {
      const t = s / subs;
      const t2 = t * t, t3 = t2 * t;
      const pt = [0, 1, 2].map((k) =>
        +(0.5 * (
          2 * p1[k] +
          (-p0[k] + p2[k]) * t +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
          (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3
        )).toFixed(4)
      );
      out.push(pt);
    }
  }
  out.push(ctrl[ctrl.length - 1]);
  return out;
}

const MAT = {
  blazerNavy: { inputs: { base_color: srgb("#111F38"), specular_roughness: 0.74, base_metalness: 0.04 } },
  lapelSlate: { inputs: { base_color: srgb("#2A3D5C"), specular_roughness: 0.46, base_metalness: 0.12 } },
  slateMetal: { inputs: { base_color: srgb("#94A9C7"), specular_roughness: 0.22, base_metalness: 0.88 } },
  blouseCream: { inputs: { base_color: srgb("#F5EDE0"), specular_roughness: 0.50, base_metalness: 0.0 } },
  skin: { inputs: { base_color: srgb("#EAC3A8"), specular_roughness: 0.46, base_metalness: 0.0 } },
  hair: { inputs: { base_color: srgb("#171C2B"), specular_roughness: 0.30, base_metalness: 0.06 } },
  sclera: { inputs: { base_color: srgb("#F7FAFF"), specular_roughness: 0.10, base_metalness: 0.0 } },
  irisNavy: { inputs: { base_color: srgb("#203D66"), specular_roughness: 0.04, base_metalness: 0.08 } },
  pupil: { inputs: { base_color: [0.004, 0.006, 0.012], specular_roughness: 0.02, base_metalness: 0.0 } },
  lip: { inputs: { base_color: srgb("#B56566"), specular_roughness: 0.34, base_metalness: 0.0 } },
  glassPin: { inputs: { base_color: srgb("#E8F2FC"), specular_roughness: 0.06, base_metalness: 0.94 } },
  studioBg: { inputs: { base_color: srgb("#0A111F"), specular_roughness: 0.92, base_metalness: 0.02 } },
  studioFloor: { inputs: { base_color: srgb("#070C17"), specular_roughness: 0.34, base_metalness: 0.12 } },
};

function makeFinger(name, xOff, yOff, zOff, len, rad, curlDeg, spreadDeg) {
  const seg1 = len * 0.56;
  const seg2 = len * 0.48;
  return {
    type: "node",
    name: `${name}_base`,
    translation: [xOff, yOff, zOff],
    rotation: { euler: [deg(curlDeg * 0.45), 0, deg(spreadDeg)] },
    children: [
      {
        type: "mesh",
        name: `${name}_prox`,
        translation: [0, -seg1 * 0.5, 0],
        geometry: { std: "capsule", radius: rad, height: seg1 + rad * 1.4, segments: 12, rings: 8 },
        materials: [MAT.skin],
      },
      {
        type: "node",
        name: `${name}_knuckle`,
        translation: [0, -seg1, 0],
        rotation: { euler: [deg(curlDeg * 0.75), 0, 0] },
        children: [
          {
            type: "mesh",
            name: `${name}_dist`,
            translation: [0, -seg2 * 0.5, 0],
            geometry: { std: "capsule", radius: rad * 0.85, height: seg2 + rad * 1.2, segments: 12, rings: 8 },
            materials: [MAT.skin],
          },
        ],
      },
    ],
  };
}

function makeArm(side, cfg) {
  const s = side === "L" ? -1 : 1;
  const upperLen = 0.27;
  const foreLen = 0.25;
  const [cT, cI, cM, cR, cP] = cfg.curls;
  const sp = cfg.spread;
  return {
    type: "node",
    name: `shoulder_${side}`,
    translation: [s * 0.165, 1.348, 0.0],
    rotation: { euler: [deg(cfg.shX), deg(cfg.shY), deg(cfg.shZ)] },
    children: [
      {
        type: "mesh",
        name: `shoulder_cap_${side}`,
        scale: [0.96, 0.90, 0.84],
        geometry: { std: "sphere", radius: 0.044, segments: 24, rings: 16 },
        materials: [MAT.blazerNavy],
      },
      {
        type: "mesh",
        name: `upper_arm_${side}`,
        translation: [0, -upperLen * 0.5, 0],
        geometry: { std: "capsule", radius: 0.040, height: upperLen + 0.05, segments: 24, rings: 14 },
        materials: [MAT.blazerNavy],
      },
      {
        type: "node",
        name: `elbow_${side}`,
        translation: [0, -upperLen, 0],
        rotation: { euler: [deg(cfg.elX), deg(cfg.elY), deg(cfg.elZ)] },
        children: [
          {
            type: "mesh",
            name: `forearm_${side}`,
            translation: [0, -foreLen * 0.5, 0],
            geometry: { std: "capsule", radius: 0.034, height: foreLen + 0.045, segments: 24, rings: 14 },
            materials: [MAT.blazerNavy],
          },
          {
            type: "mesh",
            name: `cuff_${side}`,
            translation: [0, -foreLen + 0.014, 0],
            geometry: { std: "cylinder", radius: 0.036, height: 0.032, segments: 24 },
            materials: [MAT.lapelSlate],
          },
          {
            type: "node",
            name: `wrist_${side}`,
            translation: [0, -foreLen - 0.008, 0],
            rotation: { euler: [deg(cfg.wrX), deg(cfg.wrY), deg(cfg.wrZ)] },
            children: [
              {
                type: "mesh",
                name: `palm_${side}`,
                translation: [0, -0.036, 0],
                geometry: { std: "rounded_box", size: [0.062, 0.066, 0.019], radius: 0.009, segments: 8 },
                materials: [MAT.skin],
              },
              makeFinger(`f_${side}_thumb`, -s * 0.031, -0.032, 0.008, 0.045, 0.0080, cT, -s * (26 + sp * 14)),
              makeFinger(`f_${side}_index`, -s * 0.020, -0.065, 0.002, 0.059, 0.0068, cI, -s * (6 + sp * 10)),
              makeFinger(`f_${side}_middle`, -s * 0.005, -0.067, 0.002, 0.065, 0.0070, cM, 0),
              makeFinger(`f_${side}_ring`, s * 0.011, -0.065, 0.001, 0.059, 0.0066, cR, s * (5 + sp * 8)),
              makeFinger(`f_${side}_pinky`, s * 0.024, -0.061, 0.0, 0.047, 0.0058, cP, s * (10 + sp * 12)),
            ],
          },
        ],
      },
    ],
  };
}

function makeSweepCurve(name, ctrlPts, widthStart, widthEnd, mat, aspect = 0.62) {
  const pts = smoothPath(ctrlPts, 4);
  const circle = [];
  const segs = 16;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    circle.push([+(Math.cos(a) * 1.0).toFixed(4), +(Math.sin(a) * aspect).toFixed(4)]);
  }
  const scales = pts.map((_, i) => {
    const u = i / Math.max(1, pts.length - 1);
    return +(widthStart * (1 - u) + widthEnd * u).toFixed(4);
  });
  return {
    type: "mesh",
    name,
    geometry: { std: "sweep", profile: circle, path: pts, scale: scales, caps: true },
    materials: [mat],
  };
}

function buildScene(poseId) {
  const poses = {
    idle: {
      headEuler: [2, -5, 1.5],
      hairSway: 0.0,
      browRaiseL: 0.0,
      browRaiseR: 0.0,
      smileLift: 0.005,
      mouthOpen: 0.0,
      armL: { shX: 6, shY: 0, shZ: -8, elX: -22, elY: 0, elZ: 10, wrX: 0, wrY: 12, wrZ: 0, curls: [24, 34, 38, 42, 46], spread: 0.2 },
      armR: { shX: 8, shY: 0, shZ: 8, elX: -26, elY: 0, elZ: -12, wrX: 0, wrY: -12, wrZ: 0, curls: [24, 34, 38, 42, 46], spread: 0.2 },
      camPos: [0.16, 1.44, 1.72],
      camTarget: [0.0, 1.33, 0.0],
    },
    present: {
      headEuler: [2, 5, -2],
      hairSway: 0.014,
      browRaiseL: 0.003,
      browRaiseR: 0.005,
      smileLift: 0.007,
      mouthOpen: 0.006,
      armL: { shX: 10, shY: 0, shZ: -8, elX: -46, elY: 0, elZ: 20, wrX: 0, wrY: 15, wrZ: 0, curls: [22, 30, 35, 40, 44], spread: 0.25 },
      armR: { shX: -36, shY: 12, shZ: 26, elX: -62, elY: -14, elZ: 14, wrX: -26, wrY: -65, wrZ: 18, curls: [8, 6, 8, 12, 16], spread: 0.78 },
      camPos: [0.22, 1.44, 1.84],
      camTarget: [0.05, 1.31, 0.04],
    },
    wave: {
      headEuler: [-2, -6, -4],
      hairSway: -0.018,
      browRaiseL: 0.004,
      browRaiseR: 0.006,
      smileLift: 0.009,
      mouthOpen: 0.004,
      armL: { shX: 6, shY: 0, shZ: -8, elX: -22, elY: 0, elZ: 10, wrX: 0, wrY: 10, wrZ: 0, curls: [24, 34, 38, 42, 45], spread: 0.2 },
      armR: { shX: -16, shY: 10, shZ: 32, elX: -18, elY: 0, elZ: 96, wrX: 0, wrY: 18, wrZ: -14, curls: [5, 4, 4, 7, 10], spread: 0.88 },
      camPos: [0.16, 1.46, 2.08],
      camTarget: [0.09, 1.34, 0.0],
    },
  };

  const p = poses[poseId];
  const sw = p.hairSway;

  const torsoProfile = [
    [0.0, 0.74],
    [0.160, 0.75],
    [0.154, 0.90],
    [0.124, 1.07],
    [0.146, 1.24],
    [0.162, 1.34],
    [0.136, 1.388],
    [0.092, 1.412],
    [0.052, 1.425],
    [0.0, 1.425],
  ];

  // Sleek executive hair strands framing a cleanly visible forehead
  const hairStrands = [
    makeSweepCurve("hair_side_L1", [[-0.072, 0.095, 0.022], [-0.104, 0.015, 0.026], [-0.103 + sw, -0.095, 0.018], [-0.088 + sw * 1.4, -0.185, 0.012]], 0.024, 0.013, MAT.hair),
    makeSweepCurve("hair_side_L2", [[-0.055, 0.098, -0.028], [-0.102, 0.005, -0.022], [-0.110 + sw, -0.115, -0.032], [-0.095 + sw * 1.4, -0.215, -0.038]], 0.029, 0.016, MAT.hair),
    makeSweepCurve("hair_side_R1", [[0.072, 0.095, 0.022], [0.104, 0.015, 0.026], [0.103 + sw, -0.095, 0.018], [0.088 + sw * 1.4, -0.185, 0.012]], 0.024, 0.013, MAT.hair),
    makeSweepCurve("hair_side_R2", [[0.055, 0.098, -0.028], [0.102, 0.005, -0.022], [0.110 + sw, -0.115, -0.032], [0.095 + sw * 1.4, -0.215, -0.038]], 0.029, 0.016, MAT.hair),
    makeSweepCurve("hair_back_C", [[0.0, 0.092, -0.078], [0.0, -0.015, -0.108], [sw * 0.8, -0.135, -0.102], [sw * 1.2, -0.220, -0.092]], 0.068, 0.044, MAT.hair),
    // Side-parted executive bangs sweeping cleanly above the brows
    makeSweepCurve("hair_bangs_R", [[-0.044, 0.118, 0.052], [0.018, 0.110, 0.082], [0.070, 0.082, 0.072], [0.098, 0.024, 0.042]], 0.022, 0.014, MAT.hair),
    makeSweepCurve("hair_bangs_L", [[-0.044, 0.118, 0.052], [-0.074, 0.096, 0.064], [-0.096, 0.052, 0.048]], 0.021, 0.013, MAT.hair),
  ];

  // Curved natural arched brows (calm executive expression)
  const browCurves = [
    makeSweepCurve("brow_L", [
      [-0.054, 0.036 + p.browRaiseL, 0.090],
      [-0.037, 0.042 + p.browRaiseL, 0.098],
      [-0.017, 0.038 + p.browRaiseL, 0.101],
    ], 0.0036, 0.0030, MAT.hair, 0.8),
    makeSweepCurve("brow_R", [
      [0.017, 0.038 + p.browRaiseR, 0.101],
      [0.037, 0.042 + p.browRaiseR, 0.098],
      [0.054, 0.036 + p.browRaiseR, 0.090],
    ], 0.0030, 0.0036, MAT.hair, 0.8),
  ];

  // Warm subtle curved smile lips (speech-synced opening)
  const lipCurves = [
    makeSweepCurve("lip_upper", [
      [-0.023, -0.048 + p.smileLift, 0.093],
      [-0.009, -0.046 + p.mouthOpen * 0.35, 0.100],
      [0.0, -0.047 + p.mouthOpen * 0.35, 0.101],
      [0.009, -0.046 + p.mouthOpen * 0.35, 0.100],
      [0.023, -0.048 + p.smileLift, 0.093],
    ], 0.0036, 0.0036, MAT.lip, 0.85),
    makeSweepCurve("lip_lower", [
      [-0.021, -0.050 + p.smileLift, 0.093],
      [0.0, -0.055 - p.mouthOpen, 0.100],
      [0.021, -0.050 + p.smileLift, 0.093],
    ], 0.0044, 0.0044, MAT.lip, 0.85),
  ];

  return {
    version: 2,
    nodes: [
      { type: "mesh", name: "studio_floor", translation: [0, 0, 0], geometry: { std: "grid", size: [12, 12] }, materials: [MAT.studioFloor] },
      { type: "mesh", name: "studio_backdrop", translation: [0, 2.2, -2.0], geometry: { std: "box", size: [8.0, 5.0, 0.1] }, materials: [MAT.studioBg] },

      {
        type: "node",
        name: "julia_root",
        translation: [0, 0, 0],
        children: [
          { type: "mesh", name: "lower_silhouette", translation: [0, 0.40, 0], geometry: { std: "cylinder", radius: 0.152, height: 0.80, segments: 36 }, materials: [MAT.blazerNavy] },
          { type: "mesh", name: "blazer_torso", scale: [1.05, 1.0, 0.68], geometry: { std: "revolve", profile: torsoProfile, segments: 48 }, materials: [MAT.blazerNavy] },

          // Warm cream silk V-neck blouse cleanly nestled inside blazer collar down to chest V-point
          {
            type: "mesh",
            name: "blouse_cream",
            translation: [0, 1.318, 0.094],
            scale: [0.95, 1.0, 0.30],
            geometry: { std: "cone", radius: 0.076, height: 0.22, segments: 32 },
            rotation: { euler: [deg(168), 0, 0] },
            materials: [MAT.blouseCream],
          },
          // Tailored slate lapels converging downward in a clean V (\ /) framing the silk blouse
          {
            type: "mesh",
            name: "lapel_L",
            translation: [-0.046, 1.312, 0.112],
            rotation: { euler: [deg(6), deg(-18), deg(20)] },
            geometry: { std: "rounded_box", size: [0.032, 0.215, 0.010], radius: 0.004, segments: 6 },
            materials: [MAT.lapelSlate],
          },
          {
            type: "mesh",
            name: "lapel_R",
            translation: [0.046, 1.312, 0.112],
            rotation: { euler: [deg(6), deg(18), deg(-20)] },
            geometry: { std: "rounded_box", size: [0.032, 0.215, 0.010], radius: 0.004, segments: 6 },
            materials: [MAT.lapelSlate],
          },
          { type: "mesh", name: "button_1", translation: [0, 1.15, 0.094], rotation: { euler: [deg(90), 0, 0] }, geometry: { std: "cylinder", radius: 0.0095, height: 0.008, segments: 18 }, materials: [MAT.slateMetal] },
          { type: "mesh", name: "button_2", translation: [0, 1.07, 0.091], rotation: { euler: [deg(90), 0, 0] }, geometry: { std: "cylinder", radius: 0.0095, height: 0.008, segments: 18 }, materials: [MAT.slateMetal] },
          { type: "mesh", name: "astra_lapel_pin", translation: [0.068, 1.338, 0.116], geometry: { std: "sphere", radius: 0.007, segments: 16, rings: 12 }, materials: [MAT.glassPin] },

          // Neck + Articulated Head + Surface-Aligned Face Rig + Layered 3D Hair
          {
            type: "node",
            name: "neck_joint",
            translation: [0, 1.422, 0],
            children: [
              { type: "mesh", name: "neck", translation: [0, 0.055, 0], geometry: { std: "cylinder", radius: 0.042, height: 0.12, segments: 28 }, materials: [MAT.skin] },
              {
                type: "node",
                name: "head_joint",
                translation: [0, 0.175, 0.008],
                rotation: { euler: [deg(p.headEuler[0]), deg(p.headEuler[1]), deg(p.headEuler[2])] },
                children: [
                  { type: "mesh", name: "head_cranium", scale: [0.92, 1.15, 0.98], geometry: { std: "sphere", radius: 0.106, segments: 36, rings: 28 }, materials: [MAT.skin] },
                  { type: "mesh", name: "head_chin", translation: [0, -0.066, 0.028], scale: [0.68, 0.72, 0.70], geometry: { std: "sphere", radius: 0.066, segments: 28, rings: 18 }, materials: [MAT.skin] },
                  { type: "mesh", name: "nose", translation: [0, -0.008, 0.106], rotation: { euler: [deg(-14), 0, 0] }, geometry: { std: "capsule", radius: 0.0074, height: 0.038, segments: 16, rings: 10 }, materials: [MAT.skin] },

                  // Surface-aligned Eyes
                  {
                    type: "node",
                    name: "eye_L",
                    translation: [-0.034, 0.014, 0.095],
                    children: [
                      { type: "mesh", name: "sclera_L", scale: [1.18, 0.76, 0.55], geometry: { std: "sphere", radius: 0.0145, segments: 20, rings: 14 }, materials: [MAT.sclera] },
                      { type: "mesh", name: "iris_L", translation: [0, 0, 0.0065], scale: [1.0, 1.0, 0.42], geometry: { std: "sphere", radius: 0.0088, segments: 18, rings: 12 }, materials: [MAT.irisNavy] },
                      { type: "mesh", name: "pupil_L", translation: [0, 0, 0.0095], scale: [1.0, 1.0, 0.35], geometry: { std: "sphere", radius: 0.0044, segments: 16, rings: 10 }, materials: [MAT.pupil] },
                    ],
                  },
                  {
                    type: "node",
                    name: "eye_R",
                    translation: [0.034, 0.014, 0.095],
                    children: [
                      { type: "mesh", name: "sclera_R", scale: [1.18, 0.76, 0.55], geometry: { std: "sphere", radius: 0.0145, segments: 20, rings: 14 }, materials: [MAT.sclera] },
                      { type: "mesh", name: "iris_R", translation: [0, 0, 0.0065], scale: [1.0, 1.0, 0.42], geometry: { std: "sphere", radius: 0.0088, segments: 18, rings: 12 }, materials: [MAT.irisNavy] },
                      { type: "mesh", name: "pupil_R", translation: [0, 0, 0.0095], scale: [1.0, 1.0, 0.35], geometry: { std: "sphere", radius: 0.0044, segments: 16, rings: 10 }, materials: [MAT.pupil] },
                    ],
                  },

                  ...browCurves,
                  ...lipCurves,

                  // Hair crown set slightly back so the forehead is cleanly visible
                  { type: "mesh", name: "hair_crown", translation: [0, 0.036, -0.028], scale: [1.01, 1.09, 0.99], geometry: { std: "sphere", radius: 0.106, segments: 36, rings: 24 }, materials: [MAT.hair] },
                  ...hairStrands,
                ],
              },
            ],
          },

          makeArm("L", p.armL),
          makeArm("R", p.armR),
        ],
      },

      // Astra 3-Point Executive Studio Lighting (rich navy contrast + soft warm key + crisp blue rim)
      { type: "light", name: "key_softbox", shape: "rectangle", translation: [-1.5, 2.2, 2.2], target: [0, 1.38, 0], energy: 290, size: 1.4, size_y: 1.8, color: [1.0, 0.95, 0.90] },
      { type: "light", name: "rim_astra", shape: "rectangle", translation: [1.7, 2.1, -1.2], target: [0, 1.42, 0], energy: 460, size: 1.2, size_y: 1.8, color: [0.74, 0.87, 1.0] },
      { type: "light", name: "fill_soft", shape: "rectangle", translation: [2.0, 1.4, 1.9], target: [0, 1.32, 0], energy: 90, size: 1.6, color: [0.82, 0.89, 1.0] },
      { type: "light", name: "env_navy", shape: "environment", energy: 0.045, color: [0.16, 0.24, 0.42] },

      { type: "camera", name: "portrait_cam", translation: p.camPos, target: p.camTarget },
    ],
    render: { resolution: [768, 960] },
  };
}

const outDir = path.resolve(process.argv[2] || "vork-rig");
fs.mkdirSync(outDir, { recursive: true });
for (const pose of ["idle", "present", "wave"]) {
  const scene = buildScene(pose);
  const file = path.join(outDir, `julia-vork-${pose}.json`);
  fs.writeFileSync(file, JSON.stringify(scene, null, 2) + "\n", "utf8");
}
console.log("GENERATED 3 POLISHED VORK SCENES OK");