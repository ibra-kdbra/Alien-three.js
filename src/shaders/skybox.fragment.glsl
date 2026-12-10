// The sky, seen from the surface: space through a thin, dusty atmosphere.
// Everything is relative to the player's local up (uUp) and the sun
// (uSunDir), so the horizon haze sits on the real horizon anywhere on the
// planet, day fades to night across the terminator, and the sun, the gas
// giant and the stars are dimmed by the air they shine through. Linear HDR
// output; the renderer's tone mapping takes it from here.
varying vec3 vWorldPosition;
uniform float uTime;
uniform vec3 uUp;
uniform vec3 uSunDir;
uniform float uStorm;
uniform vec3 uStormColor;

float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
        mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
        f.z);
}

float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
        v += a * noise(p);
        p *= 2.03;
        a *= 0.5;
    }
    return v;
}

// One layer of stars: a cell grid on the sphere, one candidate per cell,
// drawn as a sub-pixel point (no fat discs) with a colour temperature.
vec3 starLayer(vec3 dir, float cells, float density, float bright) {
    vec3 p = dir * cells;
    vec3 cell = floor(p);
    float h = hash(cell);
    if (h < 1.0 - density) return vec3(0.0);
    vec3 centre = cell + 0.5 + (vec3(hash(cell + 1.7), hash(cell + 3.1), hash(cell + 5.3)) - 0.5) * 0.6;
    float d = length(p - centre);
    float core = exp(-d * d * 60.0);
    float mag = pow(hash(cell + 9.2), 6.0) * bright + 0.08;
    float t = hash(cell + 11.0);
    vec3 temp = t < 0.15 ? vec3(1.0, 0.72, 0.5) : t < 0.6 ? vec3(1.0, 0.95, 0.88) : vec3(0.78, 0.86, 1.0);
    return temp * core * mag;
}

void main() {
    vec3 dir = normalize(vWorldPosition);
    float h = dot(dir, uUp);               // sine of elevation above the local horizon
    float sunElev = dot(uSunDir, uUp);
    float day = smoothstep(-0.16, 0.22, sunElev);
    float cosSun = dot(dir, uSunDir);

    // --- Space ---
    vec3 space = vec3(0.0008, 0.0009, 0.0015);
    // A faint galaxy band with dark dust lanes
    vec3 mwAxis = normalize(vec3(0.3, 0.25, -0.92));
    float band = exp(-pow(dot(dir, mwAxis) / 0.2, 2.0));
    float glow = fbm(dir * 5.0);
    float lanes = smoothstep(0.48, 0.72, fbm(dir * 13.0 + 3.1));
    space += vec3(0.012, 0.011, 0.010) * band * (0.4 + glow) * (1.0 - 0.75 * lanes);
    space += starLayer(dir, 180.0, 0.012, 9.0);
    space += starLayer(dir, 420.0, 0.010, 2.5);
    space += starLayer(dir, 900.0, 0.012, 0.6);

    // --- The gas giant: a lit sphere, its phase set by the real sun ---
    vec3 gDir = normalize(vec3(-0.55, 0.30, -0.78));
    float gRadius = 0.062;
    vec3 gRight = normalize(cross(vec3(0.0, 1.0, 0.0), gDir));
    vec3 gUp = normalize(cross(gDir, gRight));
    vec2 uv = vec2(dot(dir, gRight), dot(dir, gUp)) / gRadius;
    float gDot = dot(dir, gDir);
    vec3 body = vec3(0.0);
    float bodyMask = 0.0;
    if (gDot > 0.9) {
        // Tilted pole: bands and rings share the tilt
        float ct = cos(-0.32), st = sin(-0.32);
        vec2 t = vec2(uv.x * ct - uv.y * st, uv.x * st + uv.y * ct);
        float r = length(uv);
        // Rings: thin, translucent, banded dust; hidden behind the disc on the far side
        vec2 ru = vec2(t.x, t.y * 6.0);
        float rr = length(ru);
        if (rr > 1.3 && rr < 2.3 && !(t.y > 0.0 && r < 1.0)) {
            float fine = 0.6 + 0.4 * sin(rr * 90.0 + noise(vec3(rr * 40.0, 0.0, 1.0)) * 3.0);
            float gap = 1.0 - 0.85 * exp(-pow((rr - 1.82) / 0.035, 2.0)); // a Cassini-like gap
            float mask = smoothstep(1.3, 1.42, rr) * (1.0 - smoothstep(2.1, 2.3, rr));
            body += vec3(0.42, 0.39, 0.35) * fine * gap * mask * 0.22;
        }
        if (r < 1.0) {
            float z = sqrt(1.0 - r * r);
            vec3 n = normalize(gRight * uv.x + gUp * uv.y - gDir * z);
            float lambert = max(dot(n, uSunDir), 0.0);
            float lat = t.y;
            float turb = fbm(vec3(t * 9.0, 2.3)) * 0.6 + fbm(vec3(t.x * 30.0, t.y * 4.0, 7.0)) * 0.25;
            float bands = sin(lat * 15.0 + turb * 4.0) * 0.5 + 0.5;
            vec3 cream = vec3(0.70, 0.64, 0.55);
            vec3 tan = vec3(0.52, 0.42, 0.33);
            vec3 slate = vec3(0.36, 0.33, 0.31);
            vec3 gas = mix(mix(tan, cream, bands), slate, smoothstep(0.75, 1.0, abs(lat)) * 0.6);
            float limb = pow(z, 0.35);
            body = gas * (0.02 + 1.6 * lambert) * limb;
            body += vec3(0.25, 0.22, 0.2) * pow(1.0 - z, 3.0) * lambert * 0.4; // thin haze at the limb
            bodyMask = smoothstep(1.0, 0.985, r);
        }
    }

    // --- A small grey moon, phased by the sun ---
    vec3 mDir = normalize(vec3(0.6, 0.38, -0.7));
    float mRadius = 0.012;
    float mDot = dot(dir, mDir);
    if (mDot > 0.999) {
        vec3 mRight = normalize(cross(vec3(0.0, 1.0, 0.0), mDir));
        vec3 mUp = normalize(cross(mDir, mRight));
        vec2 muv = vec2(dot(dir, mRight), dot(dir, mUp)) / mRadius;
        float mr = length(muv);
        if (mr < 1.0) {
            float z = sqrt(1.0 - mr * mr);
            vec3 n = normalize(mRight * muv.x + mUp * muv.y - mDir * z);
            float craters = 0.7 + 0.3 * fbm(vec3(muv * 4.0, 1.0));
            body = mix(body, vec3(0.5, 0.49, 0.47) * craters * (0.01 + 1.5 * max(dot(n, uSunDir), 0.0)), smoothstep(1.0, 0.96, mr));
            bodyMask = max(bodyMask, smoothstep(1.0, 0.96, mr));
        }
    }

    // --- The atmosphere ---
    float hc = clamp(h, 0.0, 1.0);
    float airmass = 1.0 / (hc + 0.05);                 // 1 overhead, ~20 at the horizon
    float toHorizon = pow(1.0 - hc, 6.0);
    // Thin dusty air: a dark umber zenith over a butterscotch horizon (the
    // dust scatters red; a grey sky read as overcast Earth)
    vec3 zenith = vec3(0.060, 0.040, 0.034);
    vec3 horizon = vec3(0.40, 0.255, 0.155);
    vec3 skyDay = mix(zenith, horizon, toHorizon);
    // Forward scattering off fine dust: round the sun the sky turns blue
    // (the Martian sunset), with a faint warm glow wider out
    float fwd = max(cosSun, 0.0);
    skyDay += (vec3(0.62, 0.78, 1.0) * (pow(fwd, 8.0) * 0.18 + pow(fwd, 64.0) * 0.9) + vec3(1.0, 0.85, 0.7) * pow(fwd, 3.0) * 0.06) * (0.35 + 0.65 * toHorizon);
    // Twilight: when the sun is near the horizon, the horizon on its side warms
    float twilight = exp(-pow(sunElev / 0.12, 2.0));
    vec3 sunAz = normalize(uSunDir - uUp * sunElev + 1e-5);
    vec3 dirAz = normalize(dir - uUp * h + 1e-5);
    float sameSide = max(dot(sunAz, dirAz), 0.0);
    skyDay += vec3(0.38, 0.17, 0.08) * twilight * toHorizon * pow(sameSide, 2.0);
    vec3 skyNight = vec3(0.0025, 0.003, 0.005) + vec3(0.012, 0.011, 0.012) * toHorizon;
    vec3 air = mix(skyNight, skyDay, max(day, twilight * 0.5));

    // Light from space comes through the air: dimmer and redder lower down
    float depth = mix(0.04, 0.22, day);
    vec3 trans = exp(-airmass * depth * vec3(0.8, 1.0, 1.3));

    // High dust: thin wisps in the upper air, combed out by the wind and
    // lit by the sun (strongest at mid elevations, gone at night)
    vec3 wind = normalize(vec3(0.8, 0.1, 0.6));
    vec3 q = dir - wind * dot(dir, wind) * 0.97; // long along the wind, thin across it
    float wisp = fbm(q * 9.0 + vec3(uTime * 0.004, 0.0, uTime * 0.003));
    wisp = smoothstep(0.56, 0.86, wisp) * smoothstep(0.03, 0.3, h) * (1.0 - smoothstep(0.55, 0.9, h));
    air += vec3(0.035, 0.031, 0.028) * wisp * day * (0.35 + 0.65 * pow(fwd, 3.0));

    vec3 col = air;
    // Stars and the galaxy vanish in daylight, except faintly near the zenith
    col += space * trans * (1.0 - 0.92 * day);
    col = mix(col, body * trans + air * 0.35, bodyMask * (1.0 - 0.3 * day));
    col += body * (1.0 - bodyMask) * trans; // rings over the sky

    // The sun itself
    float disc = smoothstep(0.99986, 0.99994, cosSun);
    col += vec3(1.0, 0.93, 0.82) * disc * 60.0 * trans;

    // Below the horizon (only seen past distant terrain): the haze
    col = mix(col, air, smoothstep(0.0, -0.08, h)); // no band: the same air as the horizon

    // A storm swallows the sky
    col = mix(col, uStormColor, uStorm);

    gl_FragColor = vec4(col, 1.0);
}
