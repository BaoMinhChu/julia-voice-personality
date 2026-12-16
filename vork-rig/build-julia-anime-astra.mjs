// Builds Astra 6.3 (gpt-6.3-astra) "Julia - Sapphire Directive" Vork v2 animated scene
import fs from "node:fs";
import path from "node:path";
import { buildAnimeScene } from "./build-julia-anime-neon.mjs";

const outDir = path.resolve(process.argv[2] || ".");
const specPath = path.resolve(process.argv[3] || "vork-rig/astra-6.3-spec.json");
const glbFile = process.argv[4] || "julia-anime-astra.glb";

const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
const st = spec.studio;
const scene = buildAnimeScene(glbFile, {
  bgHex: st.bg_hex,
  floorHex: st.floor_hex,
  keyPos: st.key_pos,
  keyEnergy: st.key_energy,
  keyColor: st.key_color,
  rimPos: st.rim_pos,
  rimEnergy: st.rim_energy,
  rimColor: st.rim_color,
  fillPos: st.fill_pos,
  fillEnergy: st.fill_energy,
  fillColor: st.fill_color,
  envEnergy: st.env_energy,
  poses: spec.poses_deg,
});

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "julia-anime-astra.json"), JSON.stringify(scene, null, 2) + "\n", "utf8");
const mp4Scene = { ...scene, render: { resolution: [480, 600], fps: 12, duration: 6.0 } };
fs.writeFileSync(path.join(outDir, "julia-anime-astra-mp4.json"), JSON.stringify(mp4Scene), "utf8");
console.log("GENERATED ASTRA 6.3 VORK SCENES OK:", spec.title);