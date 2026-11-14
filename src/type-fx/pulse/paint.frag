// Original clean-room construction for AAAVS Type FX.
// A curved wet-pigment direction is built from nested low-frequency waves.
// Nine fixed source taps pull image and text through that direction; the
// procedural wash contributes pooled accents. Bass sets pull distance, mids
// shape streaks, treble adds a fine rim. No temporal accumulation is used.
vec4 fx(vec2 uv) {
    vec4 base = texture(uSrc, uv);
    if (uProgress <= 0.0) return base;

    float env = smoothstep(0.0, 1.0, clamp(uProgress, 0.0, 1.0));
    float bass = clamp(uBass, 0.0, 1.0);
    float mid = clamp(uMid, 0.0, 1.0);
    float treble = clamp(uTreble, 0.0, 1.0);
    float pulse = clamp(uPulse, 0.0, 1.0);
    float t = iTime * pulse;
    float aspect = max(iResolution.x, 1.0) / max(iResolution.y, 1.0);
    vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);

    float flowA = sin(p.y * 5.0 + sin(p.x * 3.2 + t * 0.18) * 1.8);
    float flowB = cos(p.x * 6.0 - p.y * 3.5 - t * 0.13);
    vec2 direction = normalize(vec2(0.75 + 0.22 * flowB, 0.30 * flowA + 0.12 * flowB));
    float pull = (0.004 + 0.022 * bass) * (0.55 + 0.45 * flowA);
    vec2 delta = direction * pull;

    // Fixed symmetric taps form a bounded directional pigment smear.
    vec4 smear = vec4(0.0);
    smear += src(uv - delta * 2.0) * 0.08;
    smear += src(uv - delta * 1.5) * 0.11;
    smear += src(uv - delta) * 0.14;
    smear += src(uv - delta * 0.5) * 0.17;
    smear += base * 0.20;
    smear += src(uv + delta * 0.5) * 0.14;
    smear += src(uv + delta) * 0.08;
    smear += src(uv + delta * 1.5) * 0.05;
    smear += src(uv + delta * 2.0) * 0.03;

    float stroke = 0.5 + 0.5 * sin((p.x * 15.0 + p.y * 7.0) + flowA * (2.2 + mid) + t * 0.12);
    float pool = smoothstep(0.78, 0.97, stroke) * (0.10 + 0.24 * mid);
    float rim = pow(max(0.0, cos(p.x * 41.0 - p.y * 26.0 + flowB * 3.0)), 18.0) * treble * 0.08;
    vec4 text = texture(uText, uv - delta * 0.45);
    vec3 pigment = mix(vec3(0.13, 0.33, 0.43), vec3(0.68, 0.28, 0.17), clamp(flowA * 0.5 + 0.5, 0.0, 1.0));
    vec3 paint = mix(smear.rgb, pigment, pool);
    paint += pigment * rim;
    paint = mix(paint, text.rgb * 0.76 + paint * 0.24, smoothstep(0.015, 0.35, max(text.r, max(text.g, text.b))) * 0.70);
    // Small source-derived variation makes the pulled type participate in wet edges.
    paint += (smear.rgb - base.rgb) * (0.10 + 0.18 * mid);
    return vec4(mix(base.rgb, paint, env), base.a);
}
