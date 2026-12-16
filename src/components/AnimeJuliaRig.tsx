import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMHumanBoneName, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import {
  ANIME_LOOK_PRESETS,
  PERSON_GESTURE_IDS,
  PERSON_GESTURE_META,
  computeAnimeJuliaFrame,
  type AnimeLookId,
  type EggRigPhase,
  type EmotionId,
  type Euler3,
  type PersonGestureId,
} from "../engine";
import type { EggEngine } from "./AnimatedEggRig";

export interface AnimeJuliaRigProps {
  emotion: EmotionId;
  phase: EggRigPhase;
  voiceLevel: number;
  engine?: EggEngine;
}

const PHASE_LABEL: Record<EggRigPhase, string> = {
  idle: "Poised Idle",
  listening: "Listening",
  "pre-dip": "Composing",
  "latency-hold": "Processing",
  speaking: "Speaking (Lip-Sync)",
  settling: "Settling",
};

const ENGINE_LABEL: Record<EggEngine, string> = {
  none: "Standby",
  gemini: "Gemini Live",
  "fail-safe": "Browser Fail-Safe",
  instant: "Instant",
};

const FINGER_BONES_L: VRMHumanBoneName[] = [
  VRMHumanBoneName.LeftIndexProximal,
  VRMHumanBoneName.LeftMiddleProximal,
  VRMHumanBoneName.LeftRingProximal,
  VRMHumanBoneName.LeftLittleProximal,
];

const FINGER_BONES_R: VRMHumanBoneName[] = [
  VRMHumanBoneName.RightIndexProximal,
  VRMHumanBoneName.RightMiddleProximal,
  VRMHumanBoneName.RightRingProximal,
  VRMHumanBoneName.RightLittleProximal,
];

function lerpEuler(node: THREE.Object3D | null | undefined, target: Euler3, alpha: number) {
  if (!node) return;
  node.rotation.x += (target[0] - node.rotation.x) * alpha;
  node.rotation.y += (target[1] - node.rotation.y) * alpha;
  node.rotation.z += (target[2] - node.rotation.z) * alpha;
}

function applyLookTint(vrm: VRM, lookId: AnimeLookId) {
  const preset = ANIME_LOOK_PRESETS[lookId];
  vrm.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const mat = m as THREE.Material & { color?: THREE.Color; shadeColorFactor?: THREE.Color };
      const name = mat.name || "";
      if (!mat.color) continue;
      if (name.includes("Tops")) {
        mat.color.setRGB(...preset.cardiganTint);
        mat.shadeColorFactor?.setRGB(preset.cardiganTint[0] * 0.72, preset.cardiganTint[1] * 0.74, preset.cardiganTint[2] * 0.85);
      } else if (name.includes("HAIR")) {
        mat.color.setRGB(...preset.hairTint);
        mat.shadeColorFactor?.setRGB(preset.hairTint[0] * 0.7, preset.hairTint[1] * 0.7, preset.hairTint[2] * 0.8);
      } else if (name.includes("EyeIris")) {
        mat.color.setRGB(...preset.irisTint);
      }
    }
  });
}

export function AnimeJuliaRig({ emotion, phase, voiceLevel, engine = "none" }: AnimeJuliaRigProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const vrmRef = useRef<VRM | null>(null);
  const lightsRef = useRef<{
    scene: THREE.Scene;
    key: THREE.DirectionalLight;
    rim: THREE.DirectionalLight;
    fill: THREE.DirectionalLight;
  } | null>(null);

  const propsRef = useRef({ emotion, phase, voiceLevel });
  propsRef.current = { emotion, phase, voiceLevel };

  const gestureRef = useRef<{ gesture: PersonGestureId; startedAtMs: number } | null>(null);
  const [lastGesture, setLastGesture] = useState<PersonGestureId>("idle");
  const [lookId, setLookId] = useState<AnimeLookId>("sapphire");
  const lookRef = useRef<AnimeLookId>(lookId);
  lookRef.current = lookId;

  const [vrmLoaded, setVrmLoaded] = useState(false);
  const [webglFallback, setWebglFallback] = useState(false);
  const [hudState, setHudState] = useState({ posture: "idle" as PersonGestureId, lipAa: 0, lipOh: 0 });
  const lastHudMs = useRef(0);

  // Sync live look tint + studio lighting immediately when user switches Sapphire (Astra 6.3) vs Ivory (Neon)
  useEffect(() => {
    const preset = ANIME_LOOK_PRESETS[lookId];
    if (vrmRef.current) applyLookTint(vrmRef.current, lookId);
    if (lightsRef.current) {
      lightsRef.current.scene.background = new THREE.Color(preset.bgHex);
      lightsRef.current.key.color.set(preset.keyHex);
      lightsRef.current.key.intensity = preset.keyIntensity;
      lightsRef.current.rim.color.set(preset.rimHex);
      lightsRef.current.rim.intensity = preset.rimIntensity;
      lightsRef.current.fill.color.set(preset.fillHex);
      lightsRef.current.fill.intensity = preset.fillIntensity;
    }
  }, [lookId]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    } catch {
      setWebglFallback(true);
      return;
    }

    const width = Math.max(260, host.clientWidth || 320);
    const height = Math.round(width * 1.25);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.94;
    renderer.domElement.className = "anime-julia-canvas";
    renderer.domElement.setAttribute("role", "img");
    renderer.domElement.setAttribute("aria-label", "Julia live 3D anime body synced to Gemini voice lip-sync and motion");
    host.innerHTML = "";
    host.appendChild(renderer.domElement);

    const preset = ANIME_LOOK_PRESETS[lookRef.current];
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(preset.bgHex);

    const camera = new THREE.PerspectiveCamera(27, width / height, 0.1, 20);
    camera.position.set(0.02, 1.30, 1.74);
    camera.lookAt(0, 1.22, 0);

    const hemi = new THREE.HemisphereLight(0xdce8ff, 0x162238, 0.85);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(preset.keyHex, preset.keyIntensity);
    key.position.set(-1.3, 2.0, 2.2);
    scene.add(key);
    const rim = new THREE.DirectionalLight(preset.rimHex, preset.rimIntensity);
    rim.position.set(1.5, 2.1, -1.6);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(preset.fillHex, preset.fillIntensity);
    fill.position.set(1.8, 1.3, 1.8);
    scene.add(fill);
    lightsRef.current = { scene, key, rim, fill };

    let disposed = false;
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    loader.load(
      "./models/julia-anime.vrm",
      (gltf) => {
        if (disposed) return;
        const vrm = gltf.userData.vrm as VRM | undefined;
        if (!vrm) {
          setWebglFallback(true);
          return;
        }
        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        VRMUtils.combineSkeletons(gltf.scene);
        VRMUtils.rotateVRM0(vrm);
        vrm.scene.traverse((o) => {
          o.frustumCulled = false;
        });
        applyLookTint(vrm, lookRef.current);
        scene.add(vrm.scene);
        vrmRef.current = vrm;
        setVrmLoaded(true);
      },
      undefined,
      () => {
        if (!disposed) setWebglFallback(true);
      },
    );

    const onResize = () => {
      if (!host || disposed) return;
      const w = Math.max(260, host.clientWidth || 320);
      const h = Math.round(w * 1.25);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    window.addEventListener("resize", onResize);

    let raf = 0;
    let prevMs = performance.now();

    const animate = (nowMs: number) => {
      if (disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - prevMs) / 1000));
      prevMs = nowMs;

      const p = propsRef.current;
      let activeGesture = null;
      if (gestureRef.current) {
        const dur = PERSON_GESTURE_META[gestureRef.current.gesture].durationSec;
        const ageSec = Math.max(0, (nowMs - gestureRef.current.startedAtMs) / 1000);
        if (ageSec < dur) activeGesture = { gesture: gestureRef.current.gesture, ageSec };
        else gestureRef.current = null;
      }

      const frame = computeAnimeJuliaFrame({
        emotion: p.emotion,
        phase: p.phase,
        voiceLevel: p.voiceLevel,
        timeSec: nowMs / 1000,
        activeGesture,
      });

      const vrm = vrmRef.current;
      if (vrm) {
        const alpha = Math.min(1, dt * 10);
        const h = vrm.humanoid;
        const b = frame.bones;

        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.Spine), b.spine, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.Chest), b.chest, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.Neck), b.neck, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.Head), b.head, alpha);

        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.LeftShoulder), b.leftShoulder, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.LeftUpperArm), b.leftUpperArm, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.LeftLowerArm), b.leftLowerArm, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.LeftHand), b.leftHand, alpha);

        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.RightShoulder), b.rightShoulder, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.RightUpperArm), b.rightUpperArm, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.RightLowerArm), b.rightLowerArm, alpha);
        lerpEuler(h.getNormalizedBoneNode(VRMHumanBoneName.RightHand), b.rightHand, alpha);

        for (let i = 0; i < FINGER_BONES_L.length; i++) {
          lerpEuler(h.getNormalizedBoneNode(FINGER_BONES_L[i]), [0, 0, b.leftFingerCurl * (0.85 + i * 0.12)], alpha);
          lerpEuler(h.getNormalizedBoneNode(FINGER_BONES_R[i]), [0, 0, -b.rightFingerCurl * (0.85 + i * 0.12)], alpha);
        }

        const em = vrm.expressionManager;
        if (em) {
          const ex = frame.expressions;
          em.setValue("aa", ex.aa);
          em.setValue("ih", ex.ih);
          em.setValue("ou", ex.ou);
          em.setValue("ee", ex.ee);
          em.setValue("oh", ex.oh);
          em.setValue("blink", ex.blink);
          em.setValue("happy", ex.happy);
          em.setValue("relaxed", ex.relaxed);
          em.setValue("surprised", ex.surprised);
          em.setValue("angry", ex.angry);
          em.setValue("sad", ex.sad);
        }

        // Subtle eye gaze + real-time VRM SpringBone hair physics
        const lEye = h.getNormalizedBoneNode(VRMHumanBoneName.LeftEye);
        const rEye = h.getNormalizedBoneNode(VRMHumanBoneName.RightEye);
        lerpEuler(lEye, [frame.lookAtPitchRad, frame.lookAtYawRad, 0], alpha);
        lerpEuler(rEye, [frame.lookAtPitchRad, frame.lookAtYawRad, 0], alpha);

        vrm.update(dt);
      }

      renderer.render(scene, camera);

      // Update lightweight React HUD telemetry at ~8Hz (zero 60Hz React re-render overhead!)
      if (nowMs - lastHudMs.current > 120) {
        lastHudMs.current = nowMs;
        setHudState((prev) => {
          const nextAa = Math.round(frame.expressions.aa * 100);
          const nextOh = Math.round(frame.expressions.oh * 100);
          if (prev.posture === frame.activePosture && prev.lipAa === nextAa && prev.lipOh === nextOh) return prev;
          return { posture: frame.activePosture, lipAa: nextAa, lipOh: nextOh };
        });
      }

      raf = requestAnimationFrame(animate);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      if (vrmRef.current) {
        VRMUtils.deepDispose(vrmRef.current.scene);
        vrmRef.current = null;
      }
      lightsRef.current = null;
      renderer.dispose();
    };
  }, []);

  const triggerGesture = (gesture: PersonGestureId) => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    gestureRef.current = gesture === "idle" ? null : { gesture, startedAtMs: now };
    setLastGesture(gesture);
  };

  const pct = Math.round(voiceLevel * 100);

  return (
    <div
      className="astra-rig anime-hero-rig"
      data-testid="anime-julia-rig"
      data-vrm-loaded={vrmLoaded ? "true" : "false"}
      data-lip-aa={hudState.lipAa}
      data-lip-oh={hudState.lipOh}
      data-active-posture={hudState.posture}
      data-look={lookId}
    >
      <div className="anime-stage-shell">
        <div ref={hostRef} className="anime-canvas-host" />
        {(!vrmLoaded || webglFallback) && (
          <img
            className="anime-stage-poster"
            src={lookId === "sapphire" ? "./vork-renders/astra-anime-idle.png" : "./vork-renders/neon-anime-idle.png"}
            alt="Julia 3D Anime Body"
          />
        )}
        <span className="anime-live-badge" data-testid="anime-live-badge">
          {webglFallback ? "3D Poster Fallback" : vrmLoaded ? "LIVE 3D VRM · 108 Bones · Lip-Sync" : "Loading 3D Anime Body…"}
        </span>
      </div>

      <div className="egg-status" role="status" aria-live="polite">
        <div className="egg-status-top">
          <span className={`pill phase phase-${phase}`} data-testid="egg-phase">{PHASE_LABEL[phase]}</span>
          <span className={`pill engine engine-${engine}`} data-testid="egg-engine">{ENGINE_LABEL[engine]}</span>
          <span className="pill" data-testid="person-posture">{hudState.posture}</span>
        </div>

        <div className="voice-meter" role="meter" aria-label="Voice level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <i style={{ width: `${pct}%`, background: lookId === "sapphire" ? "#5aa0ff" : "#d8c3a5" }} />
        </div>
        <small className="hint" data-testid="egg-voice-level">
          Anime Julia · {emotion} · voice {pct}% · lip-sync {hudState.lipAa}% · spring hair
        </small>

        <div className="chips astra-cmds" role="group" aria-label="Anime Julia Look">
          {(["sapphire", "ivory"] as AnimeLookId[]).map((id) => (
            <button
              key={id}
              type="button"
              className={`chip ${lookId === id ? "on" : ""}`}
              data-testid={`anime-look-${id}`}
              aria-pressed={lookId === id}
              onClick={() => setLookId(id)}
            >
              {id === "sapphire" ? "Sapphire (Astra 6.3)" : "Warm Ivory (Neon)"}
            </button>
          ))}
        </div>

        <div className="chips astra-cmds" role="toolbar" aria-label="Julia 3D gestures" data-testid="person-gestures">
          {PERSON_GESTURE_IDS.map((gid) => (
            <button
              key={gid}
              type="button"
              className={`chip ${lastGesture === gid ? "on" : ""}`}
              aria-pressed={lastGesture === gid}
              data-testid={`person-gesture-${gid}`}
              title={`${PERSON_GESTURE_META[gid].category} gesture`}
              onClick={() => triggerGesture(gid)}
            >
              {PERSON_GESTURE_META[gid].label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}