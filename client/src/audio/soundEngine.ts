export type SoundEventName =
  | "dice"
  | "takeoff"
  | "step"
  | "jump"
  | "fly"
  | "capture"
  | "piece_win"
  | "game_win"
  | "tornado_spawn"
  | "tornado_hit"
  | "tornado_expire";

export interface PlayOptions {
  stepIndex?: number;
}

const ALL_SOUND_NAMES: readonly SoundEventName[] = [
  "dice",
  "takeoff",
  "step",
  "jump",
  "fly",
  "capture",
  "piece_win",
  "game_win",
  "tornado_spawn",
  "tornado_hit",
  "tornado_expire"
];

const STORAGE_VOL_KEY = "aero_sfx_volume";
const STORAGE_MUTE_KEY = "aero_sfx_muted";

type OverrideState = "idle" | "loading" | "loaded" | "missing";

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.7;
  return Math.max(0, Math.min(1, v));
}

function readStorage(key: string): string | null {
  try {
    return typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private volume: number;
  private muted: boolean;
  private overrideState = new Map<SoundEventName, OverrideState>();
  private overrideBuffers = new Map<SoundEventName, AudioBuffer>();
  private probedAll = false;

  constructor() {
    const savedVol = readStorage(STORAGE_VOL_KEY);
    this.volume = savedVol !== null ? clamp01(Number(savedVol)) : 0.72;
    this.muted = readStorage(STORAGE_MUTE_KEY) === "1";
    for (const name of ALL_SOUND_NAMES) {
      this.overrideState.set(name, "idle");
    }
  }

  public unlock(): void {
    try {
      const ctx = this.ensureContext();
      if (ctx && ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      if (ctx && !this.probedAll) {
        this.probedAll = true;
        for (const name of ALL_SOUND_NAMES) {
          void this.probeOverride(name);
        }
      }
    } catch {
      // audio unavailable
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(v: number): void {
    this.volume = clamp01(v);
    writeStorage(STORAGE_VOL_KEY, String(this.volume));
    this.applyGain();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(m: boolean): void {
    this.muted = Boolean(m);
    writeStorage(STORAGE_MUTE_KEY, this.muted ? "1" : "0");
    this.applyGain();
  }

  public play(name: SoundEventName, opts?: PlayOptions): void {
    if (this.muted || this.volume <= 0.001) return;
    try {
      const ctx = this.ensureContext();
      if (!ctx || !this.masterGain) return;
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }

      const st = this.overrideState.get(name) ?? "idle";
      if (st === "idle") {
        void this.probeOverride(name);
      }

      const override = this.overrideBuffers.get(name);
      if (st === "loaded" && override) {
        const src = ctx.createBufferSource();
        src.buffer = override;
        src.connect(this.masterGain);
        src.start(ctx.currentTime);
        return;
      }

      this.playSynth(ctx, this.masterGain, name, opts);
    } catch {
      // never interrupt gameplay because of audio errors
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      this.ctx = new AudioCtor();
      this.masterGain = this.ctx.createGain();
      this.masterGain.connect(this.ctx.destination);
      this.applyGain();
      this.noiseBuffer = this.createNoiseBuffer(this.ctx, 1.5);
    }
    return this.ctx;
  }

  private applyGain(): void {
    if (!this.masterGain || !this.ctx) return;
    const target = this.muted ? 0 : this.volume;
    try {
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
    } catch {
      this.masterGain.gain.value = target;
    }
  }

  private createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private async probeOverride(name: SoundEventName): Promise<void> {
    if (typeof fetch === "undefined") {
      this.overrideState.set(name, "missing");
      return;
    }
    const current = this.overrideState.get(name);
    if (current === "loading" || current === "loaded" || current === "missing") return;
    this.overrideState.set(name, "loading");

    const ctx = this.ensureContext();
    if (!ctx) {
      this.overrideState.set(name, "missing");
      return;
    }

    const candidates = [`/sfx/${name}.mp3`, `/sfx/${name}.wav`];
    for (const url of candidates) {
      try {
        const res = await fetch(url, { cache: "force-cache" });
        if (!res.ok) continue;
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        // Guard against SPA fallback returning index.html with 200 OK
        if (ct.includes("text/html") || ct.includes("application/json")) continue;
        const arr = await res.arrayBuffer();
        if (arr.byteLength < 64) continue;
        const decoded = await ctx.decodeAudioData(arr.slice(0));
        this.overrideBuffers.set(name, decoded);
        this.overrideState.set(name, "loaded");
        return;
      } catch {
        // silently try next format / fall back to synth
      }
    }
    this.overrideState.set(name, "missing");
  }

  private playSynth(
    ctx: AudioContext,
    out: AudioNode,
    name: SoundEventName,
    opts?: PlayOptions
  ): void {
    const t = ctx.currentTime;
    switch (name) {
      case "dice":
        this.synthDice(ctx, out, t);
        break;
      case "takeoff":
        this.synthTakeoff(ctx, out, t);
        break;
      case "step":
        this.synthStep(ctx, out, t, opts?.stepIndex ?? 0);
        break;
      case "jump":
        this.synthJump(ctx, out, t);
        break;
      case "fly":
        this.synthFly(ctx, out, t);
        break;
      case "capture":
        this.synthCapture(ctx, out, t);
        break;
      case "piece_win":
        this.synthPieceWin(ctx, out, t);
        break;
      case "game_win":
        this.synthGameWin(ctx, out, t);
        break;
      case "tornado_spawn":
        this.synthTornadoSpawn(ctx, out, t);
        break;
      case "tornado_hit":
        this.synthTornadoHit(ctx, out, t);
        break;
      case "tornado_expire":
        this.synthTornadoExpire(ctx, out, t);
        break;
    }
  }

  private synthDice(ctx: AudioContext, out: AudioNode, t: number): void {
    const offsets = [0, 0.055, 0.115, 0.18, 0.25, 0.33, 0.42];
    offsets.forEach((dt, i) => {
      const start = t + dt;
      // woody pop
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      const base = 360 + ((i * 97) % 240);
      osc.frequency.setValueAtTime(base, start);
      osc.frequency.exponentialRampToValueAtTime(base * 0.55, start + 0.035);
      const amp = i === offsets.length - 1 ? 0.32 : 0.18;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(amp, start + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.045);
      osc.connect(g);
      g.connect(out);
      osc.start(start);
      osc.stop(start + 0.05);

      // crisp clatter noise
      if (this.noiseBuffer) {
        const ns = ctx.createBufferSource();
        ns.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(1600 + ((i * 310) % 1200), start);
        bp.Q.setValueAtTime(3.2, start);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, start);
        ng.gain.linearRampToValueAtTime(i === offsets.length - 1 ? 0.24 : 0.13, start + 0.002);
        ng.gain.exponentialRampToValueAtTime(0.0001, start + 0.032);
        ns.connect(bp);
        bp.connect(ng);
        ng.connect(out);
        ns.start(start, (i * 0.07) % 0.8, 0.04);
      }
    });
  }

  private synthTakeoff(ctx: AudioContext, out: AudioNode, t: number): void {
    // Rising dual-oscillator turbine spool
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const g = ctx.createGain();

    osc1.type = "triangle";
    osc2.type = "sawtooth";
    osc1.frequency.setValueAtTime(180, t);
    osc1.frequency.exponentialRampToValueAtTime(760, t + 0.34);
    osc2.frequency.setValueAtTime(182, t);
    osc2.frequency.exponentialRampToValueAtTime(775, t + 0.34);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(420, t);
    filter.frequency.exponentialRampToValueAtTime(2600, t + 0.32);

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.22, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(g);
    g.connect(out);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.4);
    osc2.stop(t + 0.4);

    // Light jet air puff
    if (this.noiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(600, t);
      bp.frequency.exponentialRampToValueAtTime(2200, t + 0.32);
      bp.Q.setValueAtTime(1.5, t);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.14, t + 0.08);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.36);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      ns.start(t, 0, 0.38);
    }
  }

  private synthStep(ctx: AudioContext, out: AudioNode, t: number, stepIndex: number): void {
    const semitone = Math.max(0, Math.min(14, stepIndex));
    const freq = 330 * Math.pow(1.059463, semitone);

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq * 1.12, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.94, t + 0.075);

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.26, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);

    osc.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 0.1);

    // Subtle wooden overtone click
    const click = ctx.createOscillator();
    const cg = ctx.createGain();
    click.type = "triangle";
    click.frequency.setValueAtTime(freq * 2.2, t);
    cg.gain.setValueAtTime(0.0001, t);
    cg.gain.linearRampToValueAtTime(0.09, t + 0.002);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
    click.connect(cg);
    cg.connect(out);
    click.start(t);
    click.stop(t + 0.036);
  }

  private synthJump(ctx: AudioContext, out: AudioNode, t: number): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(260, t);
    osc.frequency.exponentialRampToValueAtTime(780, t + 0.12);
    osc.frequency.exponentialRampToValueAtTime(560, t + 0.24);

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.28, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);

    osc.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 0.3);

    // Spring sparkle
    const hi = ctx.createOscillator();
    const hg = ctx.createGain();
    hi.type = "sine";
    hi.frequency.setValueAtTime(880, t + 0.07);
    hi.frequency.exponentialRampToValueAtTime(1320, t + 0.2);
    hg.gain.setValueAtTime(0.0001, t + 0.07);
    hg.gain.linearRampToValueAtTime(0.11, t + 0.09);
    hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    hi.connect(hg);
    hg.connect(out);
    hi.start(t + 0.07);
    hi.stop(t + 0.27);
  }

  private synthFly(ctx: AudioContext, out: AudioNode, t: number): void {
    // Jet whoosh bandpass sweep
    if (this.noiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.setValueAtTime(1.8, t);
      bp.frequency.setValueAtTime(360, t);
      bp.frequency.exponentialRampToValueAtTime(2900, t + 0.26);
      bp.frequency.exponentialRampToValueAtTime(420, t + 0.62);

      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.32, t + 0.14);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.66);

      ns.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      ns.start(t, 0.1, 0.7);
    }

    // Doppler jet tone
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(1600, t);
    osc.frequency.setValueAtTime(480, t);
    osc.frequency.exponentialRampToValueAtTime(1020, t + 0.22);
    osc.frequency.exponentialRampToValueAtTime(320, t + 0.6);

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.62);

    osc.connect(lp);
    lp.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 0.64);
  }

  private synthCapture(ctx: AudioContext, out: AudioNode, t: number): void {
    // Sub impact thump
    const sub = ctx.createOscillator();
    const sg = ctx.createGain();
    sub.type = "sine";
    sub.frequency.setValueAtTime(170, t);
    sub.frequency.exponentialRampToValueAtTime(38, t + 0.22);
    sg.gain.setValueAtTime(0.0001, t);
    sg.gain.linearRampToValueAtTime(0.42, t + 0.008);
    sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    sub.connect(sg);
    sg.connect(out);
    sub.start(t);
    sub.stop(t + 0.26);

    // Crunch noise burst
    if (this.noiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(3200, t);
      lp.frequency.exponentialRampToValueAtTime(380, t + 0.22);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.28, t + 0.005);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      ns.connect(lp);
      lp.connect(ng);
      ng.connect(out);
      ns.start(t, 0, 0.24);
    }

    // Falling cartoon whistle
    const w = ctx.createOscillator();
    const wg = ctx.createGain();
    w.type = "sine";
    w.frequency.setValueAtTime(1180, t + 0.06);
    w.frequency.exponentialRampToValueAtTime(240, t + 0.48);
    wg.gain.setValueAtTime(0.0001, t + 0.06);
    wg.gain.linearRampToValueAtTime(0.16, t + 0.1);
    wg.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    w.connect(wg);
    wg.connect(out);
    w.start(t + 0.06);
    w.stop(t + 0.52);
  }

  private synthPieceWin(ctx: AudioContext, out: AudioNode, t: number): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const start = t + idx * 0.085;
      const osc = ctx.createOscillator();
      const harm = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      harm.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      harm.frequency.setValueAtTime(freq * 2, start);

      const dur = idx === notes.length - 1 ? 0.55 : 0.22;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.22, start + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      const hg = ctx.createGain();
      hg.gain.setValueAtTime(0.35, start);

      osc.connect(g);
      harm.connect(hg);
      hg.connect(g);
      g.connect(out);

      osc.start(start);
      harm.start(start);
      osc.stop(start + dur + 0.03);
      harm.stop(start + dur + 0.03);
    });
  }

  private synthGameWin(ctx: AudioContext, out: AudioNode, t: number): void {
    const melody: Array<{ f: number; at: number; d: number; amp: number }> = [
      { f: 523.25, at: 0.0, d: 0.14, amp: 0.22 },
      { f: 659.25, at: 0.12, d: 0.14, amp: 0.22 },
      { f: 783.99, at: 0.24, d: 0.14, amp: 0.22 },
      { f: 1046.5, at: 0.36, d: 0.28, amp: 0.26 },
      { f: 783.99, at: 0.62, d: 0.14, amp: 0.2 },
      { f: 1046.5, at: 0.78, d: 0.72, amp: 0.26 },
      // warm chord sustain
      { f: 659.25, at: 0.78, d: 0.72, amp: 0.16 },
      { f: 523.25, at: 0.78, d: 0.72, amp: 0.16 },
      { f: 1318.5, at: 0.86, d: 0.64, amp: 0.12 }
    ];

    melody.forEach((n) => {
      const start = t + n.at;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(n.f, start);

      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(n.amp, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, start + n.d);

      osc.connect(g);
      g.connect(out);
      osc.start(start);
      osc.stop(start + n.d + 0.03);
    });
  }

  private synthTornadoSpawn(ctx: AudioContext, out: AudioNode, t: number): void {
    if (this.noiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.setValueAtTime(4.5, t);
      bp.frequency.setValueAtTime(220, t);
      bp.frequency.exponentialRampToValueAtTime(980, t + 0.42);

      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.setValueAtTime(6.5, t);
      lfoGain.gain.setValueAtTime(140, t);
      lfo.connect(lfoGain);
      lfoGain.connect(bp.frequency);

      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.28, t + 0.12);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.56);

      ns.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      lfo.start(t);
      ns.start(t, 0, 0.58);
      lfo.stop(t + 0.58);
    }

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(260, t);
    osc.frequency.exponentialRampToValueAtTime(620, t + 0.42);
    og.gain.setValueAtTime(0.0001, t);
    og.gain.linearRampToValueAtTime(0.09, t + 0.14);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.48);
    osc.connect(og);
    og.connect(out);
    osc.start(t);
    osc.stop(t + 0.5);
  }

  private synthTornadoHit(ctx: AudioContext, out: AudioNode, t: number): void {
    if (this.noiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.setValueAtTime(3.2, t);
      bp.frequency.setValueAtTime(920, t);
      bp.frequency.exponentialRampToValueAtTime(340, t + 0.3);
      bp.frequency.exponentialRampToValueAtTime(1450, t + 0.62);

      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.setValueAtTime(9.5, t);
      lfoGain.gain.setValueAtTime(240, t);
      lfo.connect(lfoGain);
      lfoGain.connect(bp.frequency);

      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.36, t + 0.05);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.66);

      ns.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      lfo.start(t);
      ns.start(t, 0.2, 0.68);
      lfo.stop(t + 0.68);
    }

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(680, t);
    osc.frequency.exponentialRampToValueAtTime(260, t + 0.22);
    osc.frequency.exponentialRampToValueAtTime(760, t + 0.44);
    osc.frequency.exponentialRampToValueAtTime(180, t + 0.64);
    og.gain.setValueAtTime(0.0001, t);
    og.gain.linearRampToValueAtTime(0.16, t + 0.04);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.64);
    osc.connect(og);
    og.connect(out);
    osc.start(t);
    osc.stop(t + 0.66);
  }

  private synthTornadoExpire(ctx: AudioContext, out: AudioNode, t: number): void {
    if (this.noiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.setValueAtTime(2.6, t);
      bp.frequency.setValueAtTime(780, t);
      bp.frequency.exponentialRampToValueAtTime(160, t + 0.46);

      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.2, t + 0.08);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.48);

      ns.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      ns.start(t, 0.35, 0.5);
    }
  }
}

export const soundEngine = new SoundEngine();
