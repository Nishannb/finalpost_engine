"""Unbranded app-analytics screenshot (1170x2532) for the P1 layered-explainer proof: an audience-retention chart with a sharp drop. Drawn locally; no product UI is copied."""
import sys
from PIL import Image, ImageDraw, ImageFont
W, H = 1170, 2532
B = '/System/Library/Fonts/Supplemental/Arial Bold.ttf'; R = '/System/Library/Fonts/Supplemental/Arial.ttf'
f = lambda s, b=False: ImageFont.truetype(B if b else R, s)
im = Image.new('RGB', (W, H), (247, 248, 250)); d = ImageDraw.Draw(im)
d.text((70, 150), 'Analytics', font=f(78, True), fill=(20, 22, 28))
for i, (t, on) in enumerate([('Overview', False), ('Content', True), ('Audience', False)]):
    x = 70 + i * 300; d.text((x, 290), t, font=f(44, on), fill=(20, 22, 28) if on else (120, 124, 134))
    if on: d.rectangle((x, 350, x + 200, 358), fill=(20, 22, 28))
card = (50, 420, W - 50, 1340); d.rounded_rectangle(card, 40, fill=(255, 255, 255))
d.text((100, 470), 'Audience retention', font=f(56, True), fill=(20, 22, 28))
d.text((100, 545), 'How long viewers keep watching', font=f(38), fill=(120, 124, 134))
cx0, cy0, cx1, cy1 = 120, 640, W - 110, 1190
for k in range(5):
    y = cy0 + k * (cy1 - cy0) / 4; d.line((cx0, y, cx1, y), fill=(228, 230, 235), width=3)
    d.text((cx0 - 10, y), f'{100 - k * 25}%', font=f(30), fill=(150, 154, 164), anchor='rm')
pts = []
for i in range(101):
    u = i / 100
    v = 1.0 - 0.18 * u if u < 0.45 else (0.92 - 0.45 * min(1, (u - 0.45) / 0.06)) - 0.12 * max(0, u - 0.51)
    pts.append((cx0 + u * (cx1 - cx0), cy0 + (1 - v) * (cy1 - cy0)))
d.line(pts, fill=(64, 112, 244), width=12, joint='curve')
for t, u in [('0:00', 0), ('0:30', 1 / 3), ('1:00', 2 / 3), ('1:30', 1)]:
    d.text((cx0 + u * (cx1 - cx0), cy1 + 40), t, font=f(32), fill=(150, 154, 164), anchor='mt')
for i, (lab, val) in enumerate([('Avg view duration', '0:47'), ('Impressions CTR', '7.2%')]):
    x0 = 50 + i * 545; d.rounded_rectangle((x0, 1400, x0 + 525, 1640), 36, fill=(255, 255, 255))
    d.text((x0 + 50, 1450), lab, font=f(36), fill=(120, 124, 134)); d.text((x0 + 50, 1510), val, font=f(80, True), fill=(20, 22, 28))
d.rounded_rectangle((50, 1700, W - 50, 2380), 40, fill=(255, 255, 255))
d.text((100, 1750), 'Top moments', font=f(52, True), fill=(20, 22, 28))
for i, t in enumerate(['Intro hook', 'First reveal', 'Viewer drop-off', 'Ending']):
    y = 1860 + i * 120; d.rounded_rectangle((100, y, 300, y + 90), 16, fill=(230, 233, 240)); d.text((340, y + 45), t, font=f(42), fill=(40, 44, 52), anchor='lm')
# the drop point (fractions of the image), for the annotation
drop = pts[48]
print({'dropXFrac': round(drop[0] / W, 4), 'dropYFrac': round(drop[1] / H, 4)})
im.save(sys.argv[1], optimize=True)
