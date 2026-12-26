# NOTE: logo/icon = author-provided artwork (assets/logo.png). This script
# regenerates the how-to-use diagram; icon code below is superseded reference.
#!/usr/bin/env python3
"""Original Boundless logo + how-to-use diagram, drawn purely from
geometric primitives (rect/circle/line/polygon) with PIL. No third-party
artwork, icon fonts or traced shapes."""
import io, math, struct
from PIL import Image, ImageDraw, ImageFont

import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CJK = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
CJK_B = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"

def font(size, bold=False):
    # index 2 = SC face in this TTC build is unreliable across systems;
    # default face renders Simplified Chinese correctly here (verified visually).
    return ImageFont.truetype(CJK_B if bold else CJK, size)

# ---------------------------------------------------------------- logo
def draw_logo(size=1024):
    s = size / 512.0
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # dark rounded-square base with vertical gradient, clipped by mask
    grad = Image.new("RGBA", (size, size))
    gd = ImageDraw.Draw(grad)
    top, bot = (18, 24, 43), (10, 46, 58)   # deep navy -> deep teal
    for y in range(size):
        t = y / size
        gd.line([(0, y), (size, y)], fill=tuple(int(top[i] + (bot[i]-top[i])*t) for i in range(3)) + (255,))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([16*s, 16*s, 496*s, 496*s], radius=104*s, fill=255)
    img.paste(grad, (0, 0), mask)
    # infinite dot grid (canvas points), fading toward edges
    overlay = Image.new("RGBA", (size, size), (0,0,0,0))
    overlay_draw = ImageDraw.Draw(overlay)
    step, r = 46*s, 3.6*s
    cx = cy = 256*s
    for gy in range(int(52*s), int(470*s), int(step)):
        for gx in range(int(52*s), int(470*s), int(step)):
            dist = math.hypot(gx-cx, gy-cy) / (330*s)
            a = max(10, int(64 * (1 - min(dist, 1) ** 1.6)))
            overlay_draw.ellipse([gx-r, gy-r, gx+r, gy+r], fill=(150, 220, 230, a))

    overlay.putalpha(Image.composite(overlay.getchannel('A'), Image.new('L',(size,size),0), mask))
    img.alpha_composite(overlay)
    d = ImageDraw.Draw(img, "RGBA")
    # expanding frame lines radiating out (unbounded canvas), offset up-right
    for i, (off, col, w) in enumerate([(64, (45, 212, 191, 90), 5),
                                       (40, (45, 212, 191, 150), 6),
                                       (18, (94, 234, 212, 220), 7)]):
        o = off*s
        d.rounded_rectangle([96*s+o*0.55, 96*s-o*0.55, 416*s+o*0.55, 416*s-o*0.55],
                            radius=44*s, outline=col, width=int(w*s))

    # tilted picture card, drawn on its own layer then rotated -8 degrees
    card = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    cd = ImageDraw.Draw(card, "RGBA")
    x0, y0, x1, y1 = 126*s, 166*s, 386*s, 360*s
    cd.rounded_rectangle([x0+10*s, y0+16*s, x1+10*s, y1+16*s], radius=26*s, fill=(0, 0, 0, 90))  # shadow
    cd.rounded_rectangle([x0, y0, x1, y1], radius=26*s, fill=(248, 250, 252, 255))
    # abstract geometric artwork inside the card (no stock "mountain" glyph):
    # diagonal split, big circle, two bars
    inner = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    idr = ImageDraw.Draw(inner, "RGBA")
    idr.polygon([(x0, y1), (x1, y0+70*s), (x1, y1)], fill=(20, 184, 166, 255))
    idr.polygon([(x0, y1), (x0+150*s, y0+96*s), (x1, y1)], fill=(13, 92, 110, 255))
    idr.ellipse([x0+34*s, y0+30*s, x0+118*s, y0+114*s], fill=(251, 146, 60, 255))
    idr.rounded_rectangle([x0+150*s, y0+44*s, x1-34*s, y0+66*s], radius=11*s, fill=(203, 225, 235, 255))
    idr.rounded_rectangle([x0+150*s, y0+82*s, x1-76*s, y0+104*s], radius=11*s, fill=(203, 225, 235, 160))
    cmask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(cmask).rounded_rectangle([x0+14*s, y0+14*s, x1-14*s, y1-14*s], radius=18*s, fill=255)
    inner.putalpha(Image.composite(inner.getchannel('A'), Image.new('L',(size,size),0), cmask))
    card.alpha_composite(inner)
    card = card.rotate(8, resample=Image.BICUBIC, center=(256*s, 263*s))
    img.alpha_composite(card)
    d = ImageDraw.Draw(img, "RGBA")

    # team presence dots overlapping the card's lower-right corner
    for (px, py, col) in [(356, 378, (251, 146, 60)), (398, 396, (45, 212, 191)), (330, 406, (129, 140, 248))]:
        px, py, rr = px*s, py*s, 27*s
        d.ellipse([px-rr-5*s, py-rr-5*s, px+rr+5*s, py+rr+5*s], fill=(13, 27, 42, 255))
        d.ellipse([px-rr, py-rr, px+rr, py+rr], fill=col + (255,))
        d.ellipse([px-9*s, py-15*s, px+9*s, py+3*s], fill=(255, 255, 255, 235))          # head
        d.pieslice([px-16*s, py+2*s, px+16*s, py+34*s], 180, 360, fill=(255, 255, 255, 235))  # shoulders
    return img

logo = draw_logo(1024).resize((512, 512), Image.LANCZOS)
logo.save(f"{ROOT}/build/icon.png")

# multi-size ICO: PNG-embedded entries assembled with struct (no extra packages)
sizes = [16, 24, 32, 48, 64, 128, 256]
blobs = []
for sz in sizes:
    buf = io.BytesIO()
    logo.resize((sz, sz), Image.LANCZOS).save(buf, "PNG")
    blobs.append(buf.getvalue())
header = struct.pack("<HHH", 0, 1, len(sizes))
offset = len(header) + 16 * len(sizes)
entries, payload = b"", b""
for sz, blob in zip(sizes, blobs):
    entries += struct.pack("<BBBBHHII", sz % 256, sz % 256, 0, 0, 1, 32, len(blob), offset)
    payload += blob
    offset += len(blob)
open(f"{ROOT}/build/icon.ico", "wb").write(header + entries + payload)
print("icon.png + icon.ico written, ico sizes:", sizes)

# ---------------------------------------------------------------- how-to-use
W, H = 1920, 1080
img = Image.new("RGB", (W, H), (13, 20, 34))
d = ImageDraw.Draw(img, "RGBA")
# faint dot grid backdrop
for gy in range(40, H, 56):
    for gx in range(40, W, 56):
        d.ellipse([gx-2, gy-2, gx+2, gy+2], fill=(120, 190, 205, 36))
# logo mark top-left + titles
img.paste(logo.resize((104, 104), Image.LANCZOS), (64, 48), logo.resize((104, 104), Image.LANCZOS))
d.text((196, 58), "Boundless 团队无限画布", font=font(52, True), fill=(240, 248, 250))
d.text((198, 124), "LAN team infinite canvas — how to use / 使用说明", font=font(30), fill=(148, 196, 208))

steps = [
    ("1", "下载安装", "Download & install", "双击 Setup 安装\n可自选安装位置", "Double-click the Setup exe\nPick any install folder"),
    ("2", "创建空间", "Create a space", "第一个建空间的人\n电脑就是主机", "First person creates the\nspace; their PC is the host"),
    ("3", "同事自动加入", "Teammates auto-join", "同内网自动发现\n填名字就进，无需密码", "Auto-discovered on LAN\nType a name, no password"),
    ("4", "拖图上画布", "Drag files in", "图片/视频/音频拖上画布\n实时同步、多人同看", "Drop images/video/audio\nSynced live for everyone"),
    ("5", "下载原文件·一起看", "Originals & watch", "下载的永远是原文件\n视频可一起看、同步进度", "Always the original file\nWatch video together"),
]
card_w, card_h, gap, x_start, y0 = 336, 558, 24, 64, 208
for i, (num, zh, en, zh_body, en_body) in enumerate(steps):
    x = x_start + i * (card_w + gap)
    d.rounded_rectangle([x, y0, x+card_w, y0+card_h], radius=28, fill=(22, 34, 52), outline=(45, 90, 105), width=2)
    # number badge
    d.ellipse([x+28, y0+28, x+92, y0+92], fill=(20, 184, 166))
    tw = d.textlength(num, font=font(38, True))
    d.text((x+60-tw/2, y0+40), num, font=font(38, True), fill=(8, 30, 34))
    # simple original pictogram per step
    cx, cy = x + card_w//2, y0 + 208
    if i == 0:      # download arrow into tray
        d.line([(cx, cy-64), (cx, cy+30)], fill=(94, 234, 212), width=16)
        d.polygon([(cx-34, cy+6), (cx+34, cy+6), (cx, cy+58)], fill=(94, 234, 212))
        d.rounded_rectangle([cx-78, cy+72, cx+78, cy+88], radius=8, fill=(148, 196, 208))
    elif i == 1:    # host monitor with radiating arcs
        d.rounded_rectangle([cx-84, cy-58, cx+84, cy+52], radius=14, outline=(94, 234, 212), width=10)
        d.line([(cx, cy+52), (cx, cy+82)], fill=(94, 234, 212), width=10)
        d.line([(cx-44, cy+86), (cx+44, cy+86)], fill=(94, 234, 212), width=10)
        d.ellipse([cx-14, cy-14, cx+14, cy+14], fill=(251, 146, 60))
    elif i == 2:    # three presence dots
        for j, col in enumerate([(251,146,60), (45,212,191), (129,140,248)]):
            px = cx + (j-1)*92; py = cy + (18 if j == 1 else -6)
            d.ellipse([px-38, py-38, px+38, py+38], fill=col)
            d.ellipse([px-13, py-20, px+13, py+6], fill=(255,255,255))
            d.pieslice([px-22, py+4, px+22, py+48], 180, 360, fill=(255,255,255))
    elif i == 3:    # tilted card + drag arrow
        layer = Image.new("RGBA", (card_w, 300), (0,0,0,0)); ld = ImageDraw.Draw(layer)
        ld.rounded_rectangle([78, 60, 258, 200], radius=16, fill=(248,250,252))
        ld.ellipse([104, 84, 152, 132], fill=(251,146,60))
        ld.polygon([(78,200),(168,120),(258,200)], fill=(20,184,166))
        img.paste(layer.rotate(-8, resample=Image.BICUBIC), (x, y0+108), layer.rotate(-8, resample=Image.BICUBIC))
        d = ImageDraw.Draw(img, "RGBA")
        d.line([(cx+70, cy+96), (cx+118, cy+52)], fill=(251,146,60), width=12)
        d.polygon([(cx+96, cy+44), (cx+130, cy+40), (cx+122, cy+74)], fill=(251,146,60))
    else:           # play triangle in rounded frame
        d.rounded_rectangle([cx-92, cy-64, cx+92, cy+64], radius=18, outline=(94,234,212), width=10)
        d.polygon([(cx-26, cy-36), (cx-26, cy+36), (cx+40, cy)], fill=(251,146,60))
    # texts
    d.text((x+28, y0+330), zh, font=font(37, True), fill=(240, 248, 250))
    d.text((x+28, y0+382), en, font=font(25), fill=(94, 234, 212))
    d.multiline_text((x+28, y0+424), zh_body, font=font(26), fill=(205, 224, 232), spacing=6)
    d.multiline_text((x+28, y0+492), en_body, font=font(20), fill=(130, 165, 178), spacing=4)
    # arrow to next card
    if i < 4:
        ax = x + card_w + 2
        d.polygon([(ax, y0+card_h//2-13), (ax, y0+card_h//2+13), (ax+20, y0+card_h//2)], fill=(94, 234, 212))

# footer tips bar
fy = y0 + card_h + 36
d.rounded_rectangle([64, fy, W-64, H-56], radius=24, fill=(30, 42, 60), outline=(251, 146, 60), width=2)
d.text((100, fy+26), "第一次打开的小提示 / First-run tips", font=font(32, True), fill=(251, 190, 120))
tips = [
    "Windows 防火墙弹窗 → 点「允许访问」（勾选专用网络），不然同事发现不了主机。  Firewall prompt → Allow access (private networks).",
    "SmartScreen 提示「未知发布者」→ 点「更多信息」→「仍要运行」（未签名软件的正常提示）。  SmartScreen → More info → Run anyway.",
    "主机电脑要开着 Boundless，其他人才能进；只在公司内网用，不要把端口暴露到外网。  Host PC must stay on; LAN only, never expose to the internet.",
]
for i, t in enumerate(tips):
    d.text((100, fy+80+i*44), "•  " + t, font=font(24), fill=(220, 235, 240))
img.save(f"{ROOT}/assets/how-to-use.png")
print("how-to-use.png written", img.size)
