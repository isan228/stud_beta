from pathlib import Path
import shutil
from PIL import Image, ImageDraw, ImageFont, ImageFilter

src_dir = Path(r"C:\Users\bazar\Desktop\myprojs\stud_beta\stud_beta\public\img")
out_dir = Path(r"C:\Users\bazar\Desktop\myprojs\stud_beta\stud_beta\stud_mobile\store_listing\graphics")
desk = Path(r"C:\Users\bazar\Desktop\stud_kg_play_graphics")
assets = Path(r"C:\Users\bazar\.cursor\projects\c-Users-bazar-Desktop-myprojs-stud-beta\assets")
out_dir.mkdir(parents=True, exist_ok=True)
desk.mkdir(parents=True, exist_ok=True)

logo = Image.open(src_dir / "logo.png").convert("RGBA")
icon_white = Image.open(src_dir / "icon-512.png").convert("RGBA")
print("logo", logo.size, "icon", icon_white.size)

# App icon 512x512 dark
icon = Image.new("RGBA", (512, 512), (8, 10, 18, 255))
lw, lh = logo.size
scale = min(512 * 0.82 / lw, 512 * 0.82 / lh)
nw, nh = int(lw * scale), int(lh * scale)
logo_r = logo.resize((nw, nh), Image.Resampling.LANCZOS)
icon.paste(logo_r, ((512 - nw) // 2, (512 - nh) // 2), logo_r)
icon_rgb = Image.new("RGB", (512, 512), (8, 10, 18))
icon_rgb.paste(icon, mask=icon.split()[-1])
icon_path = out_dir / "play_icon_512.png"
icon_rgb.save(icon_path, "PNG", optimize=True)
print("icon", icon_path, icon_path.stat().st_size)

# Light icon variant
base = Image.new("RGBA", (512, 512), (255, 255, 255, 255))
iw = icon_white
if iw.size != (512, 512):
    iw = iw.resize((512, 512), Image.Resampling.LANCZOS)
base.paste(iw, (0, 0), iw)
icon2_path = out_dir / "play_icon_512_light.png"
base.convert("RGB").save(icon2_path, "PNG", optimize=True)

# Feature graphic 1024x500
W, H = 1024, 500
feat = Image.new("RGB", (W, H), (8, 10, 18))
draw = ImageDraw.Draw(feat)
for y in range(H):
    t = y / H
    draw.line([(0, y), (W, y)], fill=(int(8 + 20 * t), int(14 + 40 * t), int(28 + 90 * t)))

glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([520, -80, 1100, 500], fill=(29, 161, 242, 55))
gd.ellipse([-80, 200, 420, 680], fill=(45, 91, 185, 40))
glow = glow.filter(ImageFilter.GaussianBlur(60))
feat = Image.alpha_composite(feat.convert("RGBA"), glow).convert("RGBA")

max_h = 280
s = max_h / logo.height
logo_fg = logo.resize((int(logo.width * s), int(logo.height * s)), Image.Resampling.LANCZOS)
lx, ly = 60, (H - logo_fg.height) // 2
feat.paste(logo_fg, (lx, ly), logo_fg)
feat = feat.convert("RGB")
draw = ImageDraw.Draw(feat)

font_bold = ImageFont.truetype(r"C:\Windows\Fonts\segoeuib.ttf", 64)
font_reg = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 30)
font_small = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 22)
tx = 420
draw.text((tx, 150), "stud.kg", fill=(255, 255, 255), font=font_bold)
draw.text((tx, 240), "Тесты вуза и USMLE", fill=(160, 200, 255), font=font_reg)
draw.text((tx, 290), "Подготовка к экзаменам", fill=(180, 190, 210), font=font_small)

feat_path = out_dir / "play_feature_1024x500.png"
feat.save(feat_path, "PNG", optimize=True)
print("feature", feat_path, feat_path.stat().st_size, feat.size)

# Normalize screenshots to 1080x1920 JPEG
shot_map = {
    "screenshot_home.jpg": "phone_screenshot_1_home.jpg",
    "screenshot_tests.jpg": "phone_screenshot_2_tests.jpg",
    "screenshot_usmle.jpg": "phone_screenshot_3_usmle.jpg",
}
target = (1080, 1920)
for src_name, dst_name in shot_map.items():
    src = assets / src_name
    if not src.exists():
        print("missing", src)
        continue
    im = Image.open(src).convert("RGB")
    # cover-fit into 9:16
    tw, th = target
    scale = max(tw / im.width, th / im.height)
    nw, nh = int(im.width * scale), int(im.height * scale)
    im2 = im.resize((nw, nh), Image.Resampling.LANCZOS)
    left = (nw - tw) // 2
    top = (nh - th) // 2
    im2 = im2.crop((left, top, left + tw, top + th))
    dst = out_dir / dst_name
    im2.save(dst, "JPEG", quality=90, optimize=True)
    print("shot", dst, im2.size, dst.stat().st_size)

for p in out_dir.iterdir():
    shutil.copy2(p, desk / p.name)

print("DONE", desk)
for p in sorted(desk.iterdir()):
    print(f"  {p.name} ({p.stat().st_size} bytes)")
