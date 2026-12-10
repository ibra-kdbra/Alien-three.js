import { ColorManagement, RawShaderMaterial, SRGBTransfer, type WebGLRenderer, type WebGLRenderTarget } from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";

/**
 * One full-screen pass for everything after bloom: AgX tone mapping, the
 * sRGB transfer, the film grade (curve, desaturation, split tone, vignette,
 * grain) and the low-oxygen warning (chromatic split + red pulse at the
 * edges). It replaces three separate passes (chromatic, output, grade):
 * each full-screen pass at a high pixel ratio is a full read and write of
 * millions of pixels, and on integrated GPUs those were most of the frame.
 */
export class FinalPass extends Pass {
  public uniforms = {
    tDiffuse: { value: null as unknown },
    toneMappingExposure: { value: 1 },
    uTime: { value: 0 },
    uGrain: { value: 0.035 },
    uOffset: { value: 0 },
    uWarn: { value: 0 },
  };
  private material: RawShaderMaterial;
  private quad: FullScreenQuad;
  private srgb: boolean | null = null;

  constructor() {
    super();
    this.material = new RawShaderMaterial({
      name: "FinalPass",
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        precision highp float;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        attribute vec3 position;
        attribute vec2 uv;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D tDiffuse;
        uniform float uTime;
        uniform float uGrain;
        uniform float uOffset;
        uniform float uWarn;
        #include <tonemapping_pars_fragment>
        #include <colorspace_pars_fragment>
        varying vec2 vUv;
        void main() {
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          if (uOffset > 0.0) {
            c.r = texture2D(tDiffuse, vUv + vec2(uOffset, 0.0)).r;
            c.b = texture2D(tDiffuse, vUv - vec2(uOffset, 0.0)).b;
          }
          c = AgXToneMapping(c);
          // AgX's "punchy" look: a touch warmer, more contrast, back the chroma
          float lm = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = pow(max(c * vec3(1.02, 1.0, 0.97), 0.0), vec3(1.18));
          c = lm + 1.2 * (c - lm);
          #ifdef SRGB_TRANSFER
            c = sRGBTransferOETF(vec4(c, 1.0)).rgb;
          #endif
          // Grade: a gentle filmic curve, a little less saturation, cool
          // shadows and warm highlights
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = max(c, 0.0);
          c = mix(c, c * c * (3.0 - 2.0 * c), 0.16);
          c += vec3(-0.008, 0.0, 0.01) * (1.0 - l) + vec3(0.01, 0.004, -0.008) * l;
          vec2 q = vUv - 0.5;
          float edge = dot(q, q);
          c *= 1.0 - edge * 0.5;
          // Low oxygen: a red heartbeat at the borders
          if (uWarn > 0.0) {
            float flash = 0.5 + 0.5 * sin(uTime * 8.0);
            c += vec3(0.9, 0.05, 0.02) * smoothstep(0.08, 0.5, edge) * uWarn * flash * 0.5;
          }
          // Fine animated grain (also hides banding in the haze)
          float n = fract(sin(dot(floor(gl_FragCoord.xy) + fract(uTime * 7.3) * 113.0, vec2(12.9898, 78.233))) * 43758.5453);
          c += (n - 0.5) * uGrain * (1.0 - l * 0.6);
          gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
        }`,
      defines: { AGX_TONE_MAPPING: "" },
    });
    this.quad = new FullScreenQuad(this.material);
  }

  render(renderer: WebGLRenderer, writeBuffer: WebGLRenderTarget, readBuffer: WebGLRenderTarget) {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    this.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;
    const srgb = ColorManagement.getTransfer(renderer.outputColorSpace) === SRGBTransfer;
    if (srgb !== this.srgb) {
      this.srgb = srgb;
      this.material.defines = { AGX_TONE_MAPPING: "" };
      if (srgb) this.material.defines.SRGB_TRANSFER = "";
      this.material.needsUpdate = true;
    }
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (!this.renderToScreen && this.clear) renderer.clear();
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.quad.dispose();
  }
}
