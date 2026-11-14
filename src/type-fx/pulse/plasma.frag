// Original clean-room construction for AAAVS Type FX.
// Two independent warped phase sheets are multiplied into a restrained
// interference mask. A travelling shear carries the color field across the
// type. Bass controls shear, mids broaden the field, and treble adds fine
// interference. The source lettering stays visible under the color.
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

    float shear = (0.035 + 0.13 * bass) * sin(p.y * 6.0 + t * 0.55);
    vec2 q = p + vec2(shear, 0.0);
    float broadA = sin(q.x * (7.0 + mid * 2.0) + q.y * 4.2 + t * 0.19);
    float broadB = cos(q.y * (8.5 + mid * 2.6) - q.x * 3.3 - t * 0.14);
    float layerA = 0.5 + 0.5 * sin(broadA * 2.6 + q.y * 3.0);
    float layerB = 0.5 + 0.5 * cos(broadB * 2.2 - q.x * 2.4);
    float interference = layerA * layerB;
    float fine = 0.5 + 0.5 * sin((q.x * 39.0 + q.y * 31.0) + sin(q.y * 11.0 + t * 0.4) * 2.2);
    float field = clamp(interference * (0.78 + 0.22 * fine * treble), 0.0, 1.0);

    vec3 cool = vec3(0.08, 0.23, 0.52);
    vec3 warm = vec3(0.86, 0.24, 0.39);
    vec3 gold = vec3(0.98, 0.67, 0.25);
    vec3 plasma = mix(cool, warm, smoothstep(0.12, 0.78, field));
    plasma = mix(plasma, gold, smoothstep(0.66, 0.98, field) * 0.68);
    vec4 text = texture(uText, uv + vec2(shear * 0.28, 0.0));
    vec3 surface = mix(base.rgb, plasma, 0.22 + 0.34 * mid);
    surface += plasma * fine * treble * 0.045;
    surface = mix(surface, text.rgb * (0.72 + 0.40 * field) + plasma * 0.24, smoothstep(0.015, 0.35, max(text.r, max(text.g, text.b))) * 0.76);
    return vec4(mix(base.rgb, surface, env), base.a);
}
