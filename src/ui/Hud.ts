import * as THREE from "three";
import { events } from "../utils/EventBus";
import { gameState } from "../core/GameState";
import { renderer } from "../core/Renderer";
import { queries } from "../ecs/World";
import { missionManager, getMissionTarget } from "../managers/MissionManager";
import { relayBooting } from "../ecs/systems/BeaconSystem";
import { fightLeft, bruteHealth, wardenShielded } from "../ecs/systems/CreatureSystem";
import { cutterState } from "../ecs/systems/WeaponSystem";
import { introPlaying } from "../ecs/systems/CameraSystem";
import { O2_CRITICAL, O2_LOW } from "../ecs/systems/OxygenSystem";
import { oxygenTrend, type O2Cause } from "../core/OxygenTelemetry";
import { inputManager } from "../managers/InputManager";
import { gameSettings } from "../core/GameSettings";

/**
 * The in-play HUD: objective banner (top centre), vitals (bottom left),
 * reticle with cutter heat, hit and damage direction (centre), and the
 * teaching prompt (below centre). It reads game state each frame and owns
 * no game logic; the feed and transmissions are separate modules.
 */

const $ = (id: string) => document.getElementById(id) as HTMLElement;

const CAUSE_TAG: Record<O2Cause, string> = {
  breathing: "",
  sprint: "SPRINT",
  vent: "VENT",
  contact: "CONTACT",
  bolt: "HIT",
  slam: "HIT",
  stalker: "HIT",
  fall: "FALL",
  burrower: "HIT",
  uplink: "REFILL",
};

const _cam = new THREE.Vector3();
const _proj = new THREE.Vector3();
const _camSpace = new THREE.Vector3();
const _src = new THREE.Vector3();
const _invQ = new THREE.Quaternion();

class Hud {
  private root = $("hud");
  private objective = $("objective");
  private objEyebrow = $("obj-eyebrow");
  private objText = $("obj-text");
  private objTimer = $("obj-timer");
  private objDist = $("obj-dist");
  private objPips = $("obj-pips");
  private objBarFill = $("obj-bar-fill");
  private objBossFill = $("obj-boss-fill");

  private vitals = $("vitals");
  private vitalState = $("vital-state");
  private o2Number = $("o2-number");
  private o2Fill = $("o2-fill");
  private o2Trend = $("o2-trend");
  private o2Delta = $("o2-delta");
  private o2Eta = $("o2-eta");
  private jetFill = $("jet-fill");

  private reticle = $("reticle");
  private heatFill = $("heat-fill");
  private chargeFill = $("charge-fill");
  private pulseRow = $("pulse-row");
  private pulseFill = $("pulse-fill");
  private pulseState = $("pulse-state");
  private reticleLabel = $("reticle-label");
  private killMark = $("kill-mark");
  private damageRing = $("damage-ring");
  private arcs: HTMLElement[] = [];
  private nextArc = 0;

  private threatsRoot = $("threats");
  private threats: HTMLElement[] = [];

  private prompt = $("prompt");
  private hint = $("hud-hint");

  private playing = false;
  private shown = false;
  private o2 = 100;
  private o2Max = 100;
  private deltaSum = 0;
  private deltaTimer: number | undefined;
  private jetFullSince = 0;
  private frame = 0;
  private lastObjectiveText = "";

  constructor() {
    for (let i = 0; i < 4; i++) {
      const arc = document.createElement("div");
      arc.className = "dmg-arc";
      this.damageRing.appendChild(arc);
      this.arcs.push(arc);
    }

    events.on("game:start", () => {
      this.playing = true;
    });
    events.on("game:over", () => this.hideAll());
    events.on("mission:complete", () => this.hideAll());

    events.on("player:oxygen:changed", (cur, max) => {
      this.o2 = cur;
      this.o2Max = max;
    });
    events.on("o2:delta", (amount) => this.showDelta(amount));
    events.on("player:damaged", (_amount, source) => {
      if (source) this.showDamageFrom(source);
      const v = document.getElementById("damage-vignette");
      if (v) {
        v.classList.remove("hit");
        void v.offsetWidth;
        v.classList.add("hit");
        window.setTimeout(() => v.classList.remove("hit"), 450);
      }
    });
    events.on("creature:killed", () => {
      this.killMark.classList.remove("show");
      void this.killMark.offsetWidth;
      this.killMark.classList.add("show");
    });
    events.on("hud:flash", () => this.flashBanner());

    const paintHint = () => {
      const pad = inputManager.lastDevice === "gamepad";
      const k = this.hint.querySelector("kbd");
      if (k) k.textContent = pad ? "START" : "ESC";
      const p = this.pulseRow.querySelector("kbd");
      if (p) p.textContent = pad ? "RB" : inputManager.keyLabel("pulse");
    };
    inputManager.onDeviceChange(paintHint);
    inputManager.onBindingsChange(paintHint);

    window.addEventListener("resize", () => this.updateScale());
    events.on("ui:size", () => this.updateScale());
    this.updateScale();

    const loop = () => {
      this.update();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /**
   * Scale the HUD with the window (1 at 1280×720, up to 1.5 on big
   * screens), then by the player's interface size; the menus take the
   * player's size alone.
   */
  private updateScale() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const fit = w < 768 || h < 500 ? 1 : Math.min(1.5, Math.max(1, Math.min(w / 1280, h / 720)));
    const size = gameSettings.uiSize;
    const root = document.documentElement.style;
    root.setProperty("--hud-scale", Math.min(2, fit * size).toFixed(3));
    root.setProperty("--ui-size", size.toFixed(3));
  }

  /** A one-line teaching prompt below the crosshair (null hides it). */
  public setPrompt(html: string | null) {
    if (html === null) {
      this.prompt.classList.remove("visible");
      return;
    }
    this.prompt.innerHTML = html;
    this.prompt.classList.add("visible");
  }

  private hideAll() {
    this.playing = false;
    this.threats.forEach((t) => (t.style.display = "none"));
    this.root.classList.remove("visible");
    this.root.classList.add("hidden");
    this.setPrompt(null);
  }

  private update() {
    if (!this.playing || !gameState.isPlaying) return;
    const show = !introPlaying();
    if (show !== this.shown) {
      this.shown = show;
      this.root.classList.toggle("visible", show);
    }
    if (!show) return;

    this.updateReticle();
    this.updateThreats();
    this.frame++;
    if (this.frame % 4 === 0) this.updateVitals();
    if (this.frame % 6 === 0) this.updateObjective();
  }

  // --- Objective banner ---

  private updateObjective() {
    const state = missionManager.hudState();
    if (!state) {
      this.objective.style.display = "none";
      return;
    }
    this.objective.style.display = "";

    // A fight around a booting relay or machine takes over the banner
    const fightLabel = relayBooting() ? "RELAY BOOTING" : state.boot ? state.boot.label : null;
    const wave = !!fightLabel && fightLeft() > 0;
    const evac = state.evac;
    const brute = wave || state.boss ? bruteHealth() : null;

    // The wind's clock only rides on a plain objective (not a hold, a fight or the boss)
    const breath = !wave && !evac && !state.boss && !state.boot ? state.breath : null;
    this.objective.classList.toggle("wave", wave);
    this.objective.classList.toggle("evac", (!!evac || !!breath) && !wave);
    this.objective.classList.toggle("breath", !!breath && !wave);
    this.objective.classList.toggle("gust", !!breath?.gust);
    // A timer row only for a clock that is running
    if (!evac && !breath) this.objTimer.textContent = "";
    this.objective.classList.toggle("boss", brute !== null);

    if (wave) {
      this.objEyebrow.textContent = fightLabel!;
      this.setText(`CLEAR THE STORM-SPAWN · ${fightLeft()} LEFT`);
      this.objDist.textContent = "";
    } else if (evac) {
      this.objEyebrow.textContent = evac.label;
      const t = Math.ceil(evac.remaining);
      this.objTimer.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
      this.objBarFill.style.width = `${(evac.remaining / evac.total) * 100}%`;
      this.objective.classList.toggle("soon", evac.remaining <= 60 && evac.remaining > 20);
      this.objective.classList.toggle("urgent", evac.remaining <= 20);
      this.setText(state.text);
      this.objDist.textContent = this.distanceText();
    } else if (breath) {
      // Chapter 4: the wind's clock rides on the objective
      const b = breath;
      this.objEyebrow.textContent = b.label;
      this.objTimer.textContent = `0:${String(Math.ceil(b.remaining)).padStart(2, "0")}`;
      this.objBarFill.style.width = `${Math.min(100, (b.remaining / b.total) * 100)}%`;
      this.objective.classList.remove("soon", "urgent");
      this.setText(state.text || "✓ OBJECTIVE COMPLETE");
      this.objDist.textContent = this.distanceText();
    } else if (state.boss) {
      this.objEyebrow.textContent = state.eyebrow;
      this.setText(wardenShielded() ? "BREAK THE CRYSTAL PILLARS" : state.text);
      this.objDist.textContent = "";
    } else if (state.boot) {
      this.objEyebrow.textContent = state.boot.label;
      const pct = Math.round(state.boot.progress * 100);
      this.setText(pct >= 100 ? state.text : `${state.text} · ${pct}%`);
      this.objDist.textContent = this.distanceText();
    } else {
      this.objEyebrow.textContent = state.eyebrow;
      this.setText(state.text || "✓ OBJECTIVE COMPLETE");
      this.objDist.textContent = this.distanceText();
    }
    this.objective.classList.toggle("done", !state.text && !wave && !evac);
    if (brute !== null) {
      this.objBossFill.style.width = `${brute * 100}%`;
      const name = this.objective.querySelector(".obj-boss-name");
      if (name) name.textContent = state.boss ? "THE WARDEN" : "SCAR GUARDIAN";
    }

    // Relay pips
    if (this.objPips.childElementCount !== state.relays.length) {
      this.objPips.innerHTML = state.relays.map(() => "<i></i>").join("");
    }
    state.relays.forEach((on, i) => this.objPips.children[i]?.classList.toggle("on", on));
  }

  private setText(text: string) {
    if (text === this.lastObjectiveText) return;
    this.lastObjectiveText = text;
    this.objText.textContent = text;
  }

  /** Same number the waypoint shows: metres to the target on the ground. */
  private distanceText(): string {
    const target = getMissionTarget();
    const player = queries.player.first?.object3d;
    if (!target || !player) return "";
    return `${Math.round(player.position.distanceTo(target.position))} m`;
  }

  private flashBanner() {
    this.objective.classList.remove("flash");
    void this.objective.offsetWidth;
    this.objective.classList.add("flash");
  }

  // --- Vitals ---

  private updateVitals() {
    const pct = Math.max(0, (this.o2 / this.o2Max) * 100);
    this.o2Number.textContent = String(Math.ceil(pct));
    this.o2Fill.style.width = `${pct}%`;

    const critical = pct <= O2_CRITICAL;
    const low = !critical && pct <= O2_LOW;
    this.vitals.classList.toggle("critical", critical);
    this.vitals.classList.toggle("low", low);
    this.vitalState.textContent = critical ? "◆ O₂ CRITICAL" : low ? "▲ O₂ LOW" : "";
    document.getElementById("damage-vignette")?.classList.toggle("critical", critical);

    // Trend: how fast, and the main cause
    const { perSecond, cause } = oxygenTrend();
    let arrows = "▼";
    let cls = "";
    if (perSecond > 0.05) {
      arrows = "▲▲";
      cls = "up";
    } else if (-perSecond > 3) {
      arrows = "▼▼▼";
      cls = "hurt";
    } else if (-perSecond > 1) {
      arrows = "▼▼";
      cls = "fast";
    }
    const tag = cause ? CAUSE_TAG[cause] : "";
    this.o2Trend.textContent = `${arrows}${tag ? " " + tag : ""}`;
    this.o2Trend.className = `o2-trend ${cls}`;

    // Time left at this rate, once it gets close
    const secondsLeft = perSecond < -0.05 ? this.o2 / -perSecond : Infinity;
    this.o2Eta.textContent = secondsLeft < 90 ? `≈ ${Math.ceil(secondsLeft)} s of air at this rate` : "";

    // Jetpack: only while it isn't full (and 2 s after it refills)
    const pc = queries.player.first?.playerControl;
    if (pc && pc.jetpackFuel !== undefined) {
      const max = pc.maxJetpackFuel ?? 100;
      const fuel = pc.jetpackFuel / max;
      this.jetFill.style.width = `${fuel * 100}%`;
      this.jetFill.classList.toggle("low", fuel < 0.25);
      const now = performance.now();
      if (fuel < 0.999 || pc.isJetpacking) this.jetFullSince = now;
      this.vitals.classList.toggle("jet", now - this.jetFullSince < 2000);
    }
  }

  private showDelta(amount: number) {
    if (Math.abs(amount) < 0.5) return;
    this.deltaSum += amount;
    const v = Math.round(this.deltaSum);
    this.o2Delta.textContent = `${v > 0 ? "+" : "−"}${Math.abs(v)}`;
    this.o2Delta.className = `o2-delta show ${v > 0 ? "gain" : "loss"}`;
    window.clearTimeout(this.deltaTimer);
    this.deltaTimer = window.setTimeout(() => {
      this.deltaSum = 0;
      this.o2Delta.classList.remove("show");
    }, 1500);
  }

  // --- Off-screen threats ---

  /**
   * An attack winding up out of view (a lunge crouch, a spitter's flare, a
   * slam) or a creature surfacing behind you gets a chevron at the screen
   * edge pointing at it. On-screen ones need nothing: you can see them.
   */
  private updateThreats() {
    const cam = renderer.camera;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const rx = w * 0.4;
    const ry = h * 0.36;
    let used = 0;
    for (const e of queries.creatures) {
      const c = e.creature;
      if (!c) continue;
      const attack = c.state === "telegraph" || c.state === "windup";
      const surfacing = c.state === "burrow";
      if (!attack && !surfacing) continue;

      _camSpace.copy(e.object3d.position).applyMatrix4(cam.matrixWorldInverse);
      const behind = _camSpace.z > 0;
      _proj.copy(e.object3d.position).project(cam);
      const dx = _proj.x * 0.5 * w;
      const dy = -_proj.y * 0.5 * h;
      const onScreen = !behind && Math.abs(_proj.x) < 0.92 && Math.abs(_proj.y) < 0.9;
      if (onScreen) continue;

      // Direction on screen; behind the camera, use its side
      const angle = behind ? (_camSpace.x >= 0 ? 0 : Math.PI) : Math.atan2(dy, dx);
      let el = this.threats[used];
      if (!el) {
        el = document.createElement("div");
        this.threatsRoot.appendChild(el);
        this.threats.push(el);
      }
      el.className = `threat ${attack ? "attack" : "surfacing"}`;
      el.style.display = "block";
      el.style.left = `${w / 2 + Math.cos(angle) * rx}px`;
      el.style.top = `${h / 2 + Math.sin(angle) * ry}px`;
      el.style.transform = `rotate(${angle}rad)`;
      used++;
      if (used >= 8) break;
    }
    for (let i = used; i < this.threats.length; i++) this.threats[i].style.display = "none";
  }

  // --- Reticle ---

  private updateReticle() {
    const pc = queries.player.first?.playerControl;
    if (!pc?.hasCutter) {
      this.reticle.classList.remove("hot", "warm", "locked", "charging", "charged");
      this.reticleLabel.textContent = "";
      this.vitals.classList.remove("armed");
      return;
    }
    const { heat, overheated, charge, pulseCooldown, pulseCooldownTotal, overcharge } = cutterState();
    this.reticle.classList.toggle("hot", heat > 0.5 || overheated);
    this.reticle.classList.toggle("warm", heat > 70 && !overheated);
    this.reticle.classList.toggle("locked", overheated);
    this.reticle.classList.toggle("charging", charge > 0);
    this.reticle.classList.toggle("charged", charge >= 1);
    this.reticle.classList.toggle("overcharged", overcharge > 0);
    this.heatFill.style.strokeDashoffset = String(100 - heat);
    this.chargeFill.style.strokeDashoffset = String(100 - charge * 100);
    this.reticleLabel.textContent = overheated ? "VENTING" : charge >= 1 ? "CHARGED · RELEASE" : overcharge > 0 ? "OVERCHARGED" : "";
    this.reticleLabel.style.color = overheated ? "" : "var(--sys)";

    // Pulse readiness
    this.vitals.classList.add("armed");
    const ready = pulseCooldown <= 0;
    this.pulseRow.classList.toggle("ready", ready);
    this.pulseFill.style.width = `${(1 - pulseCooldown / pulseCooldownTotal) * 100}%`;
    this.pulseState.textContent = ready ? "READY" : `${Math.ceil(pulseCooldown)} s`;
  }

  /** Light the ring segment that points at where the damage came from. */
  private showDamageFrom(source: { x: number; y: number; z: number }) {
    const cam = renderer.camera;
    cam.getWorldPosition(_cam);
    _src.set(source.x, source.y, source.z).sub(_cam);
    cam.getWorldQuaternion(_invQ).invert();
    _src.applyQuaternion(_invQ);
    // 0 = straight ahead (top of the ring), clockwise to the right
    const angle = Math.atan2(_src.x, -_src.z);
    const arc = this.arcs[this.nextArc++ % this.arcs.length];
    arc.style.transform = `rotate(${angle}rad)`;
    arc.classList.remove("on");
    void arc.offsetWidth;
    arc.classList.add("on");
    window.setTimeout(() => arc.classList.remove("on"), 800);
  }
}

export const hud = new Hud();
