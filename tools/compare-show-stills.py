# Side-by-side review sheets for a show against the Command Center stills (docs/design/SHOW-BAR.md, section 6).
# For each plate: its entry, middle and end still (first planned window) over three Command Center stills.
#   python tools/compare-show-stills.py <show stills dir> <command center stills dir> <out dir> plate=reference ...
# Both input folders come from tools/render-show-stills.mjs --plates --per 3. Needs Pillow.
import glob
import os
import re
import sys

from PIL import Image, ImageDraw, ImageFont


def groups(folder):
    out = {}
    for path in sorted(glob.glob(os.path.join(folder, 'ours_*.png'))):
        m = re.match(r'ours_(.+)_(\d+\.\d+)\.png$', os.path.basename(path))
        if m:
            out.setdefault(m.group(1), []).append(path)
    return out


def main():
    show_dir, ref_dir, out_dir = sys.argv[1:4]
    pairs = dict(arg.split('=', 1) for arg in sys.argv[4:])
    os.makedirs(out_dir, exist_ok=True)
    show, ref = groups(show_dir), groups(ref_dir)
    try:
        font = ImageFont.truetype('arial.ttf', 26)
    except OSError:
        font = ImageFont.load_default()
    w, h, bar = 960, 540, 44
    for plate, other in pairs.items():
        sheet = Image.new('RGB', (w * 3, h * 2 + bar * 2), (12, 12, 12))
        draw = ImageDraw.Draw(sheet)
        draw.text((12, 8), f'{plate}: entry, middle and end of its first window', fill=(230, 230, 230), font=font)
        draw.text((12, bar + h + 8), f'Command Center / {other}: reference for density, hierarchy and payoff', fill=(230, 230, 230), font=font)
        for i, path in enumerate(show[plate][:3]):
            sheet.paste(Image.open(path).convert('RGB').resize((w, h)), (i * w, bar))
        for i, path in enumerate(ref[other][:3]):
            sheet.paste(Image.open(path).convert('RGB').resize((w, h)), (i * w, bar * 2 + h))
        sheet.save(os.path.join(out_dir, f'compare-{plate}-vs-{other}.jpg'), quality=88)
    print(f'{len(pairs)} sheets in {os.path.abspath(out_dir)}')


if __name__ == '__main__':
    main()
