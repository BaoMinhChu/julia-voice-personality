#!/usr/bin/env python3
"""
30-minute continuous Chromium CDP endurance stress test for Julia Voice & Personality Module.
100% free-tier-safe: intercepts Worker + Gemini Live WS locally inside the browser and blocks
all real outbound calls to julia-token / generativelanguage.googleapis.com (0 real quota, 0 PIN/key).
"""
import argparse, base64, datetime, json, math, os, struct, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

SAMPLE_RATE = 24000


def build_sine_chunks():
    # 0.20s of 440Hz sine wave at 24kHz = 4800 samples = 9600 bytes
    n = 4800
    pcm = bytearray(n * 2)
    for i in range(n):
        val = int(round(math.sin(2.0 * math.pi * 440.0 * i / SAMPLE_RATE) * 16000))
        struct.pack_into("<h", pcm, i * 2, val)
    even = [
        base64.b64encode(bytes(pcm[0:2400])).decode("ascii"),
        base64.b64encode(bytes(pcm[2400:4800])).decode("ascii"),
        base64.b64encode(bytes(pcm[4800:7200])).decode("ascii"),
        base64.b64encode(bytes(pcm[7200:9600])).decode("ascii"),
    ]
    odd = [
        base64.b64encode(bytes(pcm[0:2401])).decode("ascii"),
        base64.b64encode(bytes(pcm[2401:4800])).decode("ascii"),
        base64.b64encode(bytes(pcm[4800:7201])).decode("ascii"),
        base64.b64encode(bytes(pcm[7201:9600])).decode("ascii"),
    ]
    expected_rms = math.sqrt(
        sum((struct.unpack_from("<h", pcm, i * 2)[0] / 32768.0) ** 2 for i in range(n)) / n
    )
    return even, odd, expected_rms


def make_init_script(even_chunks, odd_chunks, drop_turns):
    even_js = json.dumps(even_chunks)
    odd_js = json.dumps(odd_chunks)
    drops_js = json.dumps(list(drop_turns))
    return f"""
(() => {{
  const EVEN = {even_js};
  const ODD = {odd_js};
  const DROP_TURNS = new Set({drops_js});
  window.__stress = {{
    workerPosts: 0,
    wsOpens: 0,
    turnsSent: 0,
    webAudioStarts: 0,
    gainCreated: 0,
    analyserCreated: 0,
    turnSamplesSq: 0,
    turnSamplesN: 0,
    turnNanCount: 0,
    turnFirstAudioDt: null,
    turnStartMs: 0,
    turnComplete: false,
    resetTurn() {{
      this.turnSamplesSq = 0;
      this.turnSamplesN = 0;
      this.turnNanCount = 0;
      this.turnFirstAudioDt = null;
      this.turnStartMs = performance.now();
      this.turnComplete = false;
    }},
  }};

  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {{
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("julia-token.kim-secretary.workers.dev")) {{
      if ((init?.method || "GET").toUpperCase() === "POST") {{
        window.__stress.workerPosts++;
        await new Promise(r => setTimeout(r, 40));
        return new Response(JSON.stringify({{
          token: "auth_tokens/mock-stress-" + window.__stress.workerPosts,
          model: "gemini-4-live",
          voiceName: "Kore",
          expireTime: new Date(Date.now() + 25 * 60000).toISOString(),
        }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
      }}
      return new Response(null, {{ status: 204 }});
    }}
    return origFetch(input, init);
  }};

  const OrigWS = window.WebSocket;
  window.WebSocket = class StressWS {{
    constructor(url) {{
      this.url = url;
      this.readyState = 0;
      this.onopen = null; this.onmessage = null; this.onerror = null; this.onclose = null;
      this.dropped = false;
      if (String(url).includes("BidiGenerateContentConstrained")) {{
        window.__stress.wsOpens++;
        setTimeout(() => {{
          if (this.readyState === 3) return;
          this.readyState = 1;
          this.onopen && this.onopen();
        }}, 20);
      }} else {{ return new OrigWS(url); }}
    }}
    send(raw) {{
      const msg = JSON.parse(raw);
      if (msg.setup) {{
        setTimeout(() => {{
          if (this.readyState !== 1) return;
          this.onmessage && this.onmessage({{ data: JSON.stringify({{ setupComplete: {{}} }}) }});
        }}, 20);
      }} else if (msg.clientContent) {{
        window.__stress.turnsSent++;
        const turnIdx = window.__stress.turnsSent;
        if (DROP_TURNS.has(turnIdx) && !this.dropped) {{
          this.dropped = true;
          setTimeout(() => {{
            this.readyState = 3;
            this.onclose && this.onclose({{ code: 1001, reason: "simulated 10m server rotation" }});
          }}, 15);
          return;
        }}
        const chunks = (turnIdx % 5 === 0) ? ODD : EVEN;
        chunks.forEach((b64, i) => {{
          setTimeout(() => {{
            if (this.readyState !== 1) return;
            this.onmessage && this.onmessage({{
              data: JSON.stringify({{
                serverContent: {{ modelTurn: {{ parts: [{{ inlineData: {{ mimeType: "audio/pcm;rate={SAMPLE_RATE}", data: b64 }} }}] }} }}
              }})
            }});
            if (i === chunks.length - 1) {{
              window.__stress.turnComplete = true;
              this.onmessage && this.onmessage({{ data: JSON.stringify({{ serverContent: {{ turnComplete: true }} }}) }});
            }}
          }}, 45 + i * 35);
        }});
      }}
    }}
    close() {{ this.readyState = 3; this.onclose && this.onclose({{ code: 1000, reason: "" }}); }}
  }};

  const OrigAC = window.AudioContext || window.webkitAudioContext;
  if (OrigAC) {{
    const origCreateGain = OrigAC.prototype.createGain;
    OrigAC.prototype.createGain = function(...a) {{
      window.__stress.gainCreated++;
      return origCreateGain.apply(this, a);
    }};
    const origCreateAnalyser = OrigAC.prototype.createAnalyser;
    OrigAC.prototype.createAnalyser = function(...a) {{
      window.__stress.analyserCreated++;
      return origCreateAnalyser.apply(this, a);
    }};
  }}
  if (window.AudioBufferSourceNode) {{
    const origStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...a) {{
      window.__stress.webAudioStarts++;
      if (window.__stress.turnFirstAudioDt === null && window.__stress.turnStartMs > 0) {{
        window.__stress.turnFirstAudioDt = Math.round(performance.now() - window.__stress.turnStartMs);
      }}
      if (this.buffer) {{
        const ch = this.buffer.getChannelData(0);
        for (let i = 0; i < ch.length; i++) {{
          const v = ch[i];
          if (!Number.isFinite(v)) window.__stress.turnNanCount++;
          else {{ window.__stress.turnSamplesSq += v * v; window.__stress.turnSamplesN++; }}
        }}
      }}
      return origStart.apply(this, a);
    }};
  }}
}})();
"""


def sample_cdp(cdp):
    cdp.send("HeapProfiler.collectGarbage")
    m = cdp.send("Performance.getMetrics")["metrics"]
    kv = {item["name"]: item["value"] for item in m}
    return {
        "jsHeapUsedMB": round(kv.get("JSHeapUsedSize", 0) / (1024 * 1024), 3),
        "jsHeapTotalMB": round(kv.get("JSHeapTotalSize", 0) / (1024 * 1024), 3),
        "domNodes": int(kv.get("Nodes", 0)),
        "jsEventListeners": int(kv.get("JSEventListeners", 0)),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="https://baominhchu.github.io/julia-voice-personality/")
    ap.add_argument("--duration-sec", type=int, default=1800)
    ap.add_argument("--interval-sec", type=float, default=5.0)
    ap.add_argument("--sample-every-sec", type=int, default=60)
    ap.add_argument("--report", default="stress-30m-report.json")
    ap.add_argument("--progress", default="stress-30m-progress.jsonl")
    args = ap.parse_args()

    even_chunks, odd_chunks, expected_rms = build_sine_chunks()
    est_turns = max(6, int(args.duration_sec / args.interval_sec))
    drop_turns = {max(3, est_turns // 3), max(5, (2 * est_turns) // 3)}

    prompts = [
        "Morning Julia, keep the focus sharp.",
        "Wait, why are you teasing me like that?",
        "I am stressed about the deadline today.",
        "Give me your best professional sarcasm.",
        "Quick status check on our mission.",
    ]

    started_utc = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    t_start = time.monotonic()
    samples = []
    ttfas = []
    rms_list = []
    nan_total = 0
    turns_ok = 0
    turns_failed = 0
    blocked_real_voice_calls = 0
    errors = []

    Path(args.progress).write_text("", encoding="utf-8")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--autoplay-policy=no-user-gesture-required"])
        try:
            ctx = browser.new_context()
            page = ctx.new_page()

            # Hard safety guard: abort any unexpected outbound network call to Worker or Gemini API
            def block_real_voice(route):
                nonlocal blocked_real_voice_calls
                blocked_real_voice_calls += 1
                route.abort()

            page.route("**/*julia-token.kim-secretary.workers.dev/**", block_real_voice)
            page.route("**/*generativelanguage.googleapis.com/**", block_real_voice)

            cdp = ctx.new_cdp_session(page)
            cdp.send("Performance.enable")
            cdp.send("HeapProfiler.enable")
            page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
            page.add_init_script(make_init_script(even_chunks, odd_chunks, drop_turns))

            resp = page.goto(args.url + "?stress=" + str(int(time.time())), wait_until="networkidle")
            page.locator('input[placeholder="Enter PIN to unlock"]').fill("0000")
            page.get_by_role("button", name="Unlock & Verify PIN").click()
            page.locator('[data-testid="ws-warm-pill"]').wait_for(timeout=8000)

            baseline = sample_cdp(cdp)
            baseline["elapsedSec"] = 0
            baseline["turnsCompleted"] = 0
            samples.append(baseline)
            print(f"[0s] BASELINE heap={baseline['jsHeapUsedMB']}MB nodes={baseline['domNodes']} listeners={baseline['jsEventListeners']}", flush=True)
            last_sample_t = t_start

            idx = 0
            while (time.monotonic() - t_start) < args.duration_sec:
                t_turn = time.monotonic()
                prompt = prompts[idx % len(prompts)]
                idx += 1
                page.evaluate("() => window.__stress.resetTurn()")
                page.locator('input[aria-label="Say something to the egg"]').fill(f"{prompt} #{idx}")
                page.get_by_role("button", name="Talk to Julia").click()
                try:
                    page.wait_for_function("() => window.__stress.turnComplete === true", timeout=6000)
                    page.wait_for_timeout(120)
                    st = page.evaluate("""() => ({
                      ttfa: window.__stress.turnFirstAudioDt,
                      sq: window.__stress.turnSamplesSq,
                      n: window.__stress.turnSamplesN,
                      nans: window.__stress.turnNanCount,
                    })""")
                    if st["ttfa"] is not None and st["n"] == 4800 and st["nans"] == 0:
                        turns_ok += 1
                        ttfas.append(st["ttfa"])
                        rms_list.append(math.sqrt(st["sq"] / st["n"]))
                    else:
                        turns_failed += 1
                        nan_total += st["nans"]
                except Exception as ex:
                    turns_failed += 1
                    errors.append(f"turn {idx}: {ex}")

                now = time.monotonic()
                if (now - last_sample_t) >= args.sample_every_sec:
                    snap = sample_cdp(cdp)
                    snap["elapsedSec"] = round(now - t_start, 1)
                    snap["turnsCompleted"] = turns_ok
                    snap["medianTtfaMs"] = sorted(ttfas)[len(ttfas) // 2] if ttfas else None
                    samples.append(snap)
                    with open(args.progress, "a", encoding="utf-8") as fh:
                        fh.write(json.dumps(snap) + "\n")
                    print(
                        f"[{snap['elapsedSec']}s] turns={turns_ok} fail={turns_failed} heap={snap['jsHeapUsedMB']}MB "
                        f"nodes={snap['domNodes']} listeners={snap['jsEventListeners']} medTTFA={snap['medianTtfaMs']}ms",
                        flush=True,
                    )
                    last_sample_t = now

                sleep_rem = args.interval_sec - (time.monotonic() - t_turn)
                if sleep_rem > 0 and (time.monotonic() - t_start) < args.duration_sec:
                    time.sleep(min(sleep_rem, max(0.0, args.duration_sec - (time.monotonic() - t_start))))

            final_cdp = sample_cdp(cdp)
            final_cdp["elapsedSec"] = round(time.monotonic() - t_start, 1)
            final_cdp["turnsCompleted"] = turns_ok
            samples.append(final_cdp)
            counters = page.evaluate("""() => ({
              workerPosts: window.__stress.workerPosts,
              wsOpens: window.__stress.wsOpens,
              gainCreated: window.__stress.gainCreated,
              analyserCreated: window.__stress.analyserCreated,
              webAudioStarts: window.__stress.webAudioStarts,
            })""")
        finally:
            browser.close()

    q = max(1, len(ttfas) // 4)
    first_q_ttfa = round(sum(ttfas[:q]) / q, 1) if ttfas else None
    last_q_ttfa = round(sum(ttfas[-q:]) / q, 1) if ttfas else None
    first_q_rms = sum(rms_list[:q]) / q if rms_list else 0.0
    last_q_rms = sum(rms_list[-q:]) / q if rms_list else 0.0
    rms_drift_pct = round(abs(last_q_rms - first_q_rms) / expected_rms * 100.0, 5) if expected_rms else 0.0
    heap_delta_mb = round(final_cdp["jsHeapUsedMB"] - baseline["jsHeapUsedMB"], 3)
    node_delta = final_cdp["domNodes"] - baseline["domNodes"]
    listener_delta = final_cdp["jsEventListeners"] - baseline["jsEventListeners"]

    passed = (
        turns_ok > 0
        and turns_failed == 0
        and nan_total == 0
        and len(errors) == 0
        and blocked_real_voice_calls == 0
        and counters["gainCreated"] == 1
        and counters["analyserCreated"] == 1
        and listener_delta == 0
        and heap_delta_mb < 15.0
        and rms_drift_pct < 0.01
    )

    report = {
        "status": "PASS" if passed else "FAIL",
        "startedAtUtc": started_utc,
        "finishedAtUtc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "durationSec": round(time.monotonic() - t_start, 1),
        "url": args.url,
        "httpStatus": resp.status if resp else None,
        "realExternalVoiceCalls": blocked_real_voice_calls,
        "turnsOk": turns_ok,
        "turnsFailed": turns_failed,
        "nanSamples": nan_total,
        "consoleErrors": errors,
        "counters": counters,
        "memory": {
            "baselineHeapMB": baseline["jsHeapUsedMB"],
            "finalHeapMB": final_cdp["jsHeapUsedMB"],
            "heapDeltaMB": heap_delta_mb,
            "baselineDomNodes": baseline["domNodes"],
            "finalDomNodes": final_cdp["domNodes"],
            "domNodeDelta": node_delta,
            "baselineListeners": baseline["jsEventListeners"],
            "finalListeners": final_cdp["jsEventListeners"],
            "listenerDelta": listener_delta,
        },
        "audioQuality": {
            "expectedRms": round(expected_rms, 6),
            "firstQuarterRms": round(first_q_rms, 6),
            "lastQuarterRms": round(last_q_rms, 6),
            "rmsDriftPct": rms_drift_pct,
            "firstQuarterAvgTtfaMs": first_q_ttfa,
            "lastQuarterAvgTtfaMs": last_q_ttfa,
        },
        "samples": samples,
    }
    Path(args.report).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    summary = {k: v for k, v in report.items() if k != "samples"}
    print(json.dumps(summary, indent=2), flush=True)

    step_summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if step_summary:
        with open(step_summary, "a", encoding="utf-8") as sf:
            sf.write(f"## Julia Voice 30-Min Continuous Stress Test: **{report['status']}**\n\n")
            sf.write(f"- **Duration:** `{report['durationSec']}s` (`{turns_ok}` ok / `{turns_failed}` failed, `0` real Gemini quota calls)\n")
            sf.write(f"- **Memory (post-GC CDP):** `{baseline['jsHeapUsedMB']} MB` -> `{final_cdp['jsHeapUsedMB']} MB` (`delta {heap_delta_mb:+.3f} MB`)\n")
            sf.write(f"- **Listeners / Audio Graph:** listeners `{baseline['jsEventListeners']} -> {final_cdp['jsEventListeners']}` (`delta {listener_delta}`), `gainNodes={counters['gainCreated']}`, `analyserNodes={counters['analyserCreated']}`\n")
            sf.write(f"- **Audio Quality:** 440Hz RMS `{first_q_rms:.6f} -> {last_q_rms:.6f}` (`drift {rms_drift_pct}%`), TTFA `{first_q_ttfa}ms -> {last_q_ttfa}ms`\n")

    if not passed:
        sys.exit(1)


if __name__ == "__main__":
    main()