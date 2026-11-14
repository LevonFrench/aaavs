// Original clean-room construction for AAAVS Type FX.
// A curved stream coordinate and a pair of offset sine families make narrow
// luminous threads. Bass bends the stream, mids spread the strands, treble
// sharpens their highlights. Motion and beat response are pulse-gated.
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

    float bend = sin(p.y * 4.6 + t * 0.45) * (0.08 + 0.16 * bass)
               + sin(p.y * 9.0 - t * 0.23) * 0.025;
    float streamX = p.x + bend;
    float separation = 1.0 + 0.42 * mid;
    float phase1 = streamX * (17.0 * separation) + sin(p.y * 6.0 + t * 0.25) * 1.7;
    float phase2 = streamX * (27.0 * separation) - p.y * 4.0 + cos(p.y * 3.8 - t * 0.31) * 1.3;
    float line1 = 1.0 - smoothstep(0.10, 0.29, abs(sin(phase1)));
    float line2 = 1.0 - smoothstep(0.06, 0.25, abs(sin(phase2)));
    float strand = clamp(line1 * 0.62 + line2 * 0.47, 0.0, 1.0);
    float glintPhase = phase1 * 2.6 + p.y * 13.0 - t * 0.55;
    float glint = pow(max(0.0, cos(glintPhase)), 22.0) * (0.12 + 0.42 * treble) * pulse;

    vec2 sampleUv = uv + vec2(bend * 0.10, sin(p.x * 7.0 + t * 0.22) * 0.012 * pulse);
    vec4 text = texture(uText, sampleUv);
    vec3 threadColor = mix(vec3(0.11, 0.32, 0.49), vec3(0.53, 0.90, 0.98), clamp(strand + glint, 0.0, 1.0));
    float ink = smoothstep(0.015, 0.35, max(text.r, max(text.g, text.b)));
    vec3 flowing = base.rgb * (0.79 + 0.21 * (1.0 - strand * 0.35));
    flowing += threadColor * (strand * (0.13 + 0.22 * mid) + glint);
    flowing = mix(flowing, text.rgb * (0.80 + 0.35 * strand) + threadColor * strand * 0.20, ink * 0.72);
    // A narrow attraction tint pulls along thread paths while leaving gaps open.
    flowing += threadColor * strand * (1.0 - ink) * 0.045;
    return vec4(mix(base.rgb, flowing, env), base.a);
}
