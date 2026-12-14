import * as THREE from "three";
import { events } from "../utils/EventBus";
import { renderer } from "../core/Renderer";
import { gameSettings } from "../core/GameSettings";

/**
 * Captions for the sounds that warn (opt-in, Settings → Accessibility): a
 * short line under the crosshair with an arrow that points where the sound
 * came from and keeps pointing there as you turn, so a player who cannot
 * hear the stalker's click still knows it is behind them. Three at most;
 * a repeat refreshes its line instead of stacking.
 */

const LIFE_MS = 2600;
const MAX = 3;

interface Line {
  el: HTMLElement;
  arrow: HTMLElement;
  text: string;
  source: THREE.Vector3 | null;
  until: number;
}

const _cam = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _invQ = new THREE.Quaternion();

class Captions {
  private root: HTMLElement | null = null;
  private lines: Line[] = [];
  private raf = 0;

  constructor() {
    events.on("sound:caption", (text, source) => this.show(text, source));
    events.on("game:start", () => this.clear());
  }

  private show(text: string, source?: { x: number; y: number; z: number }) {
    if (!gameSettings.captions) return;
    this.root ??= document.getElementById("captions");
    if (!this.root) return;
    let line = this.lines.find((l) => l.text === text);
    if (!line) {
      const el = document.createElement("div");
      el.className = "caption";
      const arrow = document.createElement("span");
      arrow.className = "caption-arrow";
      arrow.textContent = "▲";
      const label = document.createElement("span");
      label.textContent = text;
      el.append(arrow, label);
      this.root.appendChild(el);
      line = { el, arrow, text, source: null, until: 0 };
      this.lines.push(line);
      while (this.lines.length > MAX) this.drop(this.lines[0]);
    }
    line.el.classList.remove("out");
    line.until = performance.now() + LIFE_MS;
    line.source = source ? (line.source ?? new THREE.Vector3()).set(source.x, source.y, source.z) : null;
    line.arrow.style.visibility = source ? "visible" : "hidden";
    this.paint();
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = () => {
    this.raf = 0;
    const now = performance.now();
    for (const l of [...this.lines]) {
      if (now > l.until + 300) this.drop(l);
      else if (now > l.until) l.el.classList.add("out");
    }
    this.paint();
    if (this.lines.length) this.raf = requestAnimationFrame(this.tick);
  };

  /** Each arrow from the camera: up is ahead, clockwise to the right. */
  private paint() {
    const cam = renderer.camera;
    cam.getWorldPosition(_cam);
    cam.getWorldQuaternion(_invQ).invert();
    for (const l of this.lines) {
      if (!l.source) continue;
      _rel.copy(l.source).sub(_cam).applyQuaternion(_invQ);
      l.arrow.style.transform = `rotate(${Math.atan2(_rel.x, -_rel.z)}rad)`;
    }
  }

  private drop(l: Line) {
    l.el.remove();
    this.lines = this.lines.filter((x) => x !== l);
  }

  private clear() {
    for (const l of [...this.lines]) this.drop(l);
  }
}

export const captions = new Captions();

/** Caption a sound (does nothing unless the player turned captions on). */
export function caption(text: string, source?: { x: number; y: number; z: number }) {
  events.emit("sound:caption", text, source);
}
