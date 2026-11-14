#!/usr/bin/env python3
"""Read-only structural inventory generator for Winamp AVS 0.2 preset files."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
from collections import Counter
from pathlib import Path


SIGNATURE = b"Nullsoft AVS Preset 0.2\x1a"
LIST_ID = -2
DLL_RENDER_BASE = 16384

BUILTINS = {
    0: "Render / Simple Spectrum",
    1: "Render / Dot Plane",
    2: "Render / Oscilloscope Star",
    3: "Trans / Fade Out",
    4: "Trans / Blitter Feedback",
    5: "Trans / Non-Fade Clear",
    6: "Trans / Blur",
    7: "Render / Bass Spin",
    8: "Render / Particles",
    9: "Trans / Rotating Blitter",
    10: "Misc / SVP Loader",
    11: "Trans / Color Fade",
    12: "Trans / Contrast Enhancement",
    13: "Render / Rotating Star",
    14: "Render / Oscilloscope Rings",
    15: "Trans / Movement",
    16: "Trans / Scatter",
    17: "Render / Dot Grid",
    18: "Misc / Stack",
    19: "Render / Dot Fountain",
    20: "Trans / Water",
    21: "Misc / Comment",
    22: "Trans / Brightness",
    23: "Trans / Interleave",
    24: "Trans / Grain",
    25: "Trans / Clear Screen",
    26: "Trans / Mirror",
    27: "Render / Starfield",
    28: "Render / Text",
    29: "Trans / Bump",
    30: "Trans / Mosaic",
    31: "Trans / Water Bump",
    32: "Render / AVI",
    33: "Misc / BPM",
    34: "Render / Picture",
    35: "Trans / Dynamic Distance Modifier",
    36: "Render / SuperScope",
    37: "Trans / Invert",
    38: "Trans / Onetone",
    39: "Render / TimeScope",
    40: "Misc / Set Render Mode",
    41: "Render / Interferences",
    42: "Trans / Dynamic Shift",
    43: "Trans / Dynamic Movement",
    44: "Trans / Fast Brightness",
    45: "Trans / Dynamic Color Modifier",
}

BLEND_MODES = {
    0: "ignore",
    1: "replace",
    2: "50/50",
    3: "maximum",
    4: "additive",
    5: "subtract source from destination",
    6: "subtract destination from source",
    7: "every other line",
    8: "every other pixel",
    9: "xor",
    10: "adjustable alpha",
    11: "multiply",
    12: "buffer depth alpha",
    13: "minimum",
}

TRUE_APE_DEPENDENCIES = {
    "Color Map": "colormap.ape",
    "Holden03: Convolution Filter": "convolution.ape",
    "Jheriko : MULTIFILTER": "multifilter.ape",
    "Texer": "texer.ape",
}

# Straight int32 save/load layouts from the preserved AVS 2.81d source.
FLAT_INT_FIELDS = {
    1: ["rotation_velocity", "color_0", "color_1", "color_2", "color_3", "color_4", "angle", "radius_x32"],
    3: ["fade_length", "color"],
    4: ["scale", "beat_scale", "blend", "on_beat_change", "subpixel"],
    5: ["color", "blend", "nonfade_value"],
    6: ["enabled_mode", "rounding_mode"],
    8: ["enabled", "color", "max_distance", "size", "beat_size", "blend"],
    9: ["zoom_scale", "rotation_direction", "blend", "beat_change", "beat_rotation_speed", "beat_zoom_scale", "beat_change_scale", "subpixel"],
    11: ["enabled", "red_fader", "green_fader", "blue_fader", "beat_red_fader", "beat_green_fader", "beat_blue_fader"],
    12: ["enabled", "near_color", "replacement_color", "distance"],
    16: ["enabled"],
    18: ["direction", "global_buffer", "blend_mode", "adjustable_blend"],
    20: ["enabled"],
    22: ["enabled", "blend", "average_blend", "red_percent", "green_percent", "blue_percent", "dissociate", "color", "exclude", "distance"],
    23: ["enabled", "x", "y", "color", "blend", "average_blend", "on_beat", "beat_x", "beat_y", "beat_duration"],
    24: ["enabled", "blend", "average_blend", "max_static", "static_grain"],
    25: ["enabled", "color", "blend", "average_blend", "only_first_frame"],
    26: ["enabled", "mode", "on_beat", "smooth", "slower"],
    30: ["enabled", "quality", "beat_quality", "blend", "average_blend", "on_beat", "beat_duration"],
    33: ["enabled", "arbitrary_timing", "skip_beats", "invert", "arbitrary_ms", "skip_count", "skip_first"],
    37: ["enabled"],
    38: ["enabled", "color", "blend", "average_blend", "invert_depth"],
    40: ["line_blend_mode_raw"],
    44: ["direction"],
}

COLOR_FIELDS = {
    "color", "near_color", "replacement_color", "color_0", "color_1", "color_2", "color_3", "color_4"
}


class ParseError(Exception):
    pass


def i32(data: bytes, pos: int) -> int:
    if pos + 4 > len(data):
        raise ParseError(f"int32 at {pos} exceeds {len(data)} bytes")
    return struct.unpack_from("<i", data, pos)[0]


def u32(data: bytes, pos: int) -> int:
    if pos + 4 > len(data):
        raise ParseError(f"uint32 at {pos} exceeds {len(data)} bytes")
    return struct.unpack_from("<I", data, pos)[0]


def ctext(data: bytes) -> str:
    return data.split(b"\0", 1)[0].decode("cp1252", errors="replace")


def rgb(value: int) -> dict:
    value &= 0xFFFFFF
    return {
        "win32_rgb_int": value,
        "rgb_hex": f"#{value & 0xff:02x}{(value >> 8) & 0xff:02x}{(value >> 16) & 0xff:02x}",
    }


def read_rstring(data: bytes, pos: int) -> tuple[str, int]:
    size = u32(data, pos)
    pos += 4
    if size == 0:
        return "", pos
    if size > 32769 or pos + size > len(data):
        raise ParseError(f"invalid AVS string length {size} at {pos - 4}")
    return ctext(data[pos : pos + size]), pos + size


def parse_code_strings(data: bytes, count: int, legacy_size: int = 256) -> tuple[list[str], int]:
    if not data:
        raise ParseError("empty code component payload")
    if data[0] == 1:
        pos = 1
        strings = []
        for _ in range(count):
            value, pos = read_rstring(data, pos)
            strings.append(value)
        return strings, pos
    need = count * legacy_size
    if len(data) < need:
        raise ParseError(f"legacy code payload requires {need} bytes")
    return [ctext(data[n * legacy_size : (n + 1) * legacy_size]) for n in range(count)], need


def words(data: bytes, pos: int = 0) -> list[int]:
    return [i32(data, p) for p in range(pos, len(data) - 3, 4)]


def ascii_runs(data: bytes) -> list[dict]:
    out = []
    for match in re.finditer(rb"[\x20-\x7e]{3,}", data):
        out.append({"offset": match.start(), "text": match.group().decode("ascii")})
    return out


def decode_palette(data: bytes, first_field: str, tail_fields: list[str]) -> dict:
    pos = 0
    result = {first_field: i32(data, pos)}
    pos += 4
    count = i32(data, pos)
    pos += 4
    result["colors"] = [rgb(i32(data, pos + i * 4)) for i in range(max(0, min(16, count)))]
    pos += 4 * max(0, min(16, count))
    result["num_colors"] = count
    for name in tail_fields:
        if pos + 4 <= len(data):
            result[name] = i32(data, pos)
            pos += 4
    return result


def decode_parameters(effect_id: int, external_id: str | None, data: bytes) -> dict:
    try:
        if external_id == "AVS 2.8+ Effect List Config":
            use_code = i32(data, 0)
            init, pos = read_rstring(data, 4)
            frame, pos = read_rstring(data, pos)
            return {"use_code": use_code, "init_code": init, "frame_code": frame, "decoded_bytes": pos}
        if external_id == "Channel Shift":
            vals = words(data)
            return dict(zip(["mode", "randomize_on_beat"], vals))
        if external_id == "Color Reduction":
            return {"legacy_filename": ctext(data[:260]), "levels": i32(data, 260) if len(data) >= 264 else None}
        if external_id == "Multiplier":
            return {"multiplier_mode": i32(data, 0)}
        if effect_id == 21:
            text, pos = read_rstring(data, 0)
            return {"comment": text, "decoded_bytes": pos}
        if effect_id == 36:
            code, pos = parse_code_strings(data, 4)
            out = dict(zip(["point_code", "frame_code", "beat_code", "init_code"], code))
            out["audio_source_code"] = i32(data, pos); pos += 4
            count = i32(data, pos); pos += 4
            out["num_colors"] = count
            out["colors"] = [rgb(i32(data, pos + i * 4)) for i in range(max(0, min(16, count)))]
            pos += 4 * max(0, min(16, count))
            out["draw_mode"] = i32(data, pos) if pos + 4 <= len(data) else None
            source = out["audio_source_code"]
            out["audio_channel"] = {0: "left", 1: "right", 2: "center"}.get(source & 3, "unknown")
            out["audio_data"] = "spectrum" if source & 4 else "waveform"
            return out
        if effect_id == 43:
            code, pos = parse_code_strings(data, 4)
            out = dict(zip(["point_code", "frame_code", "beat_code", "init_code"], code))
            names = ["subpixel", "rectangular_coordinates", "grid_x", "grid_y", "blend", "wrap", "source_buffer", "no_movement"]
            out.update(dict(zip(names, words(data, pos))))
            return out
        if effect_id == 45:
            code, pos = parse_code_strings(data, 4)
            out = dict(zip(["pixel_code", "frame_code", "beat_code", "init_code"], code))
            if pos + 4 <= len(data): out["recompute_table"] = i32(data, pos)
            return out
        if effect_id == 42:
            code, pos = parse_code_strings(data, 3)
            out = dict(zip(["init_code", "frame_code", "beat_code"], code))
            out.update(dict(zip(["blend", "subpixel"], words(data, pos))))
            return out
        if effect_id == 35:
            code, pos = parse_code_strings(data, 4)
            out = dict(zip(["point_code", "frame_code", "beat_code", "init_code"], code))
            out.update(dict(zip(["blend", "subpixel"], words(data, pos))))
            return out
        if effect_id == 29:
            out = dict(zip(["enabled", "on_beat", "beat_duration", "depth", "beat_depth", "blend", "average_blend"], words(data[:28])))
            pos = 28
            for name in ["frame_code", "beat_code", "init_code"]:
                out[name], pos = read_rstring(data, pos)
            out.update(dict(zip(["show_light", "invert", "old_style", "source_buffer"], words(data, pos))))
            return out
        if effect_id == 15:
            effect = i32(data, 0)
            pos = 4
            out = {"effect": effect}
            if effect == 32767:
                if data[pos : pos + 6] == b"!rect ":
                    out["legacy_rectangular_marker"] = True
                    pos += 6
                if pos < len(data) and data[pos] == 1:
                    out["custom_code"], pos = read_rstring(data, pos + 1)
                else:
                    out["custom_code"] = ctext(data[pos : pos + 256])
                    pos += min(256, len(data) - pos)
            out.update(dict(zip(["blend", "source_mapped", "rectangular_coordinates", "subpixel", "wrap"], words(data, pos))))
            return out
        if effect_id == 27:
            vals = words(data)
            names = ["enabled", "color", "blend", "average_blend", "warp_speed_float_bits", "max_stars", "on_beat", "beat_speed_float_bits", "beat_duration"]
            out = dict(zip(names, vals))
            if len(data) >= 36:
                out["warp_speed"] = struct.unpack_from("<f", data, 16)[0]
                out["beat_speed"] = struct.unpack_from("<f", data, 28)[0]
            if "color" in out: out["color"] = rgb(out["color"])
            return out
        if effect_id == 0:
            return decode_palette(data, "effect", [])
        if effect_id == 14:
            return decode_palette(data, "effect", ["size", "source"])
        if effect_id == 17:
            count = i32(data, 0)
            pos = 4
            out = {"num_colors": count, "colors": [rgb(i32(data, pos + i * 4)) for i in range(max(0, min(16, count)))]}
            pos += 4 * max(0, min(16, count))
            out.update(dict(zip(["spacing", "x_movement", "y_movement", "blend"], words(data, pos))))
            return out
        if effect_id in FLAT_INT_FIELDS:
            out = dict(zip(FLAT_INT_FIELDS[effect_id], words(data)))
            for key in list(out):
                if key in COLOR_FIELDS:
                    out[key] = rgb(out[key])
            if effect_id == 40 and "line_blend_mode_raw" in out:
                raw = out["line_blend_mode_raw"] & 0xFFFFFFFF
                out["enabled"] = bool(raw & 0x80000000)
                out["blend_mode_code"] = raw & 0xFF
                out["blend_mode"] = BLEND_MODES.get(raw & 0xFF, "unknown")
                out["adjustable_alpha"] = (raw >> 8) & 0xFF
                out["line_size"] = (raw >> 16) & 0xFF
            return out
    except (ParseError, struct.error, IndexError) as exc:
        return {"decode_error": str(exc)}
    return {}


def length_strings(data: bytes) -> list[dict]:
    """Find AVS RString fields heuristically, retaining offsets for auditability."""
    out = []
    for pos in range(0, max(0, len(data) - 4)):
        n = u32(data, pos)
        if n < 2 or n > 32769 or pos + 4 + n > len(data):
            continue
        raw = data[pos + 4 : pos + 4 + n]
        if raw[-1] != 0:
            continue
        body = raw[:-1]
        if not body or any((b < 9 or (13 < b < 32)) for b in body):
            continue
        printable = sum(1 for b in body if 32 <= b < 127 or b in (9, 10, 13))
        if printable / len(body) < 0.9:
            continue
        out.append({"offset": pos, "encoded_length": n, "text": body.decode("cp1252", errors="replace")})
    # Suppress overlapping false positives, preferring the earliest/largest field.
    selected = []
    occupied_until = -1
    for item in sorted(out, key=lambda x: (x["offset"], -x["encoded_length"])):
        if item["offset"] >= occupied_until:
            selected.append(item)
            occupied_until = item["offset"] + 4 + item["encoded_length"]
    return selected


def decode_list_header(data: bytes, root: bool) -> tuple[dict, int]:
    if not data:
        raise ParseError("empty effect-list payload")
    first = data[0]
    pos = 1
    mode = first
    fields = {}
    if not root and first & 0x80:
        mode = (first & ~0x80) | u32(data, pos)
        pos += 4
        ext_end = ((mode >> 24) & 0xFF) + 5
        names = [
            "input_blend_value",
            "output_blend_value",
            "input_buffer",
            "output_buffer",
            "input_invert",
            "output_invert",
        ]
        for name in names:
            # Literal r_list.cpp behavior is `if (pos < ext)`, rather than a
            # seek to ext. This matters for old 0x1c headers in this pack.
            if pos < ext_end and pos + 4 <= len(data):
                fields[name] = i32(data, pos)
                pos += 4
        for name in ["beat_render", "beat_render_frames"]:
            if pos < ext_end - 4 and pos + 4 <= len(data):
                fields[name] = i32(data, pos)
                pos += 4
        # AVS does not seek to ext_end. The 0x24 size is four bytes larger than
        # its eight int32 fields (the source says "+ 4 cause we fucked up"),
        # while legacy 0x1c headers stop after the first six fields at byte 29.
    blend_in = (mode >> 8) & 31
    blend_out = ((mode >> 16) & 31) ^ 1
    return {
        "mode_raw": mode,
        "enabled": not bool(mode & 2),
        "clear_every_frame": bool(mode & 1),
        "input_blend_mode_code": blend_in,
        "input_blend_mode": BLEND_MODES.get(blend_in, "unknown"),
        "output_blend_mode_code": blend_out,
        "output_blend_mode": BLEND_MODES.get(blend_out, "unknown"),
        "extended_size": (mode >> 24) & 0xFF,
        **fields,
    }, pos


def parse_effect_list(data: bytes, root: bool = False) -> dict:
    settings, pos = decode_list_header(data, root)
    effects = []
    warnings = []
    ordinal = 0
    while pos < len(data):
        start = pos
        if pos + 4 > len(data):
            warnings.append(f"trailing {len(data) - pos} bytes at offset {pos}")
            break
        effect_id = i32(data, pos)
        pos += 4
        external_id = None
        if effect_id >= DLL_RENDER_BASE:
            if pos + 32 > len(data):
                warnings.append(f"truncated external id at offset {pos}")
                break
            external_id = ctext(data[pos : pos + 32])
            pos += 32
        if pos + 4 > len(data):
            warnings.append(f"missing payload length at offset {pos}")
            break
        payload_len = i32(data, pos)
        pos += 4
        if payload_len < 0 or pos + payload_len > len(data):
            warnings.append(f"invalid payload length {payload_len} at offset {pos - 4}")
            break
        payload = data[pos : pos + payload_len]
        pos += payload_len
        if effect_id == LIST_ID:
            name = "Effect List"
        elif external_id:
            name = external_id
        else:
            name = BUILTINS.get(effect_id, f"Unknown built-in {effect_id}")
        parameters = decode_parameters(effect_id, external_id, payload)
        effect = {
            "ordinal": ordinal,
            "file_offset": start,
            "effect_id": effect_id,
            "name": name,
            "record_kind": (
                "effect_list" if effect_id == LIST_ID else
                "effect_list_code_extension" if external_id == "AVS 2.8+ Effect List Config" else
                "renderer"
            ),
            "executable_renderer": effect_id != LIST_ID and external_id != "AVS 2.8+ Effect List Config",
            "payload_length": payload_len,
            "payload_sha256": hashlib.sha256(payload).hexdigest(),
            "parameters": parameters,
        }
        # Leaf payload bytes are the lossless fallback for unsupported or
        # partially understood configs. List payloads are represented by their
        # decoded child chunks to avoid duplicating whole subtrees in JSON.
        if effect_id != LIST_ID:
            effect["payload_hex"] = payload.hex()
        if effect_id != LIST_ID and (not parameters or external_id in TRUE_APE_DEPENDENCIES):
            effect["int32_words"] = words(payload)
            effect["ascii_runs"] = ascii_runs(payload)
            effect["detected_strings"] = length_strings(payload)
        if external_id:
            effect["external_id"] = external_id
        if effect_id == LIST_ID:
            try:
                effect["list"] = parse_effect_list(payload, root=False)
            except ParseError as exc:
                effect["parse_error"] = str(exc)
        effects.append(effect)
        ordinal += 1
    return {"settings": settings, "effects": effects, "warnings": warnings, "consumed_bytes": pos}


def walk_effects(effect_list: dict, depth: int = 0):
    for effect in effect_list["effects"]:
        yield depth, effect
        if "list" in effect:
            yield from walk_effects(effect["list"], depth + 1)


def parse_preset(path: Path, root: Path) -> dict:
    data = path.read_bytes()
    if not data.startswith(SIGNATURE):
        raise ParseError("signature mismatch")
    root_list = parse_effect_list(data[len(SIGNATURE) :], root=True)
    counts = Counter()
    external = Counter()
    max_depth = 0
    for depth, effect in walk_effects(root_list):
        counts[effect["name"]] += 1
        if effect.get("external_id"):
            external[effect["external_id"]] += 1
        max_depth = max(max_depth, depth)
    return {
        "path": path.relative_to(root).as_posix(),
        "source_absolute_path": str(path),
        "size_bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "signature": SIGNATURE.decode("cp1252"),
        "effect_count_recursive": sum(counts.values()),
        "max_effect_list_depth": max_depth,
        "effect_counts": dict(sorted(counts.items())),
        "external_effect_counts": dict(sorted(external.items())),
        "root": root_list,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source = args.source.resolve()
    presets = []
    failures = []
    for path in sorted(source.rglob("*.avs"), key=lambda p: p.as_posix().casefold()):
        try:
            presets.append(parse_preset(path, source))
        except Exception as exc:
            failures.append({"path": str(path), "error": str(exc)})
    total_effects = Counter()
    external_effects = Counter()
    referenced_files = Counter()
    for preset in presets:
        total_effects.update(preset["effect_counts"])
        external_effects.update(preset["external_effect_counts"])
        for _depth, effect in walk_effects(preset["root"]):
            for run in effect.get("ascii_runs", []):
                for match in re.findall(r"(?i)([^\\/:*?\"<>|\x00-\x1f]+\.(?:bmp|png|jpg|jpeg|avi))", run["text"]):
                    referenced_files[Path(match.strip()).name] += 1
    dependencies = []
    for effect_name, filename in TRUE_APE_DEPENDENCIES.items():
        dependency_path = source.parent / filename
        dependencies.append({
            "effect_name": effect_name,
            "filename": filename,
            "usage_count": external_effects.get(effect_name, 0),
            "resolved_path": str(dependency_path),
            "present": dependency_path.is_file(),
        })
    resources = []
    for filename, count in sorted(referenced_files.items()):
        resource_path = source.parent / filename
        resources.append({
            "filename": filename,
            "reference_count": count,
            "resolved_path": str(resource_path),
            "present": resource_path.is_file(),
        })
    result = {
        "format": "winamp-avs-preset-inventory/v1",
        "source_root": str(source),
        "preset_count": len(presets),
        "failure_count": len(failures),
        "record_count_recursive": sum(total_effects.values()),
        "effect_list_count": total_effects.get("Effect List", 0),
        "effect_list_code_extension_count": total_effects.get("AVS 2.8+ Effect List Config", 0),
        "executable_renderer_count": (
            sum(total_effects.values())
            - total_effects.get("Effect List", 0)
            - total_effects.get("AVS 2.8+ Effect List Config", 0)
        ),
        "aggregate_effect_counts": dict(sorted(total_effects.items())),
        "aggregate_external_effect_counts": dict(sorted(external_effects.items())),
        "plugin_dependencies": dependencies,
        "referenced_resources": resources,
        "failures": failures,
        "presets": presets,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
