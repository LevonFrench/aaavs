// Original clean-room construction for AAAVS Type FX.
// The text wall rides a sum of two broad ridge waves and a finer cross-ripple.
// Bass raises the broad relief, mids enliven the ripples, and treble adds a
// quiet grain edge. Time is gated by uPulse; no frame history is used.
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

    float drift = t * (0.10 + 0.20 * bass);
    float ridgeA = sin(p.y * (18.0 + 5.0 * bass) + p.x * 2.2 + drift);
    float ridgeB = sin(p.y * 31.0 - p.x * 3.4 - drift * 0.63 + 0.7);
    float height = ridgeA * (0.12 + 0.10 * bass)
                 + ridgeB * (0.025 + 0.055 * mid)
                 + sin((p.x + p.y * 0.42) * 57.0 + t * 0.16) * (0.006 + 0.018 * treble);

    vec2 warped = uv + vec2(height * 0.18, height * 0.045);
    vec4 text = texture(uText, warped);
    float slope = cos(p.y * (18.0 + 5.0 * bass) + p.x * 2.2 + drift);
    float face = clamp(0.50 + 0.30 * slope - height * 1.2, 0.0, 1.0);
    vec3 sand = mix(vec3(0.15, 0.095, 0.055), vec3(0.76, 0.49, 0.23), face);
    vec3 litText = text.rgb * (0.76 + 0.36 * face) + vec3(0.18, 0.085, 0.028) * smoothstep(0.015, 0.35, max(text.r, max(text.g, text.b))) * (0.18 + 0.30 * face);
    vec3 scene = mix(base.rgb, sand, 0.18 + 0.24 * smoothstep(0.015, 0.35, max(text.r, max(text.g, text.b))));
    scene = mix(scene, litText + sand * (1.0 - smoothstep(0.015, 0.35, max(text.r, max(text.g, text.b)))) * 0.16, 0.64);
    scene += vec3(0.10, 0.050, 0.020) * smoothstep(0.015, 0.35, max(text.r, max(text.g, text.b))) * max(slope, 0.0) * (0.18 + 0.22 * bass);
    return vec4(mix(base.rgb, scene, env), base.a);
}
