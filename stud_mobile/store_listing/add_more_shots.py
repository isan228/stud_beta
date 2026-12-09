from pathlib import Path
import shutil
from PIL import Image

assets = Path(r"C:\Users\bazar\.cursor\projects\c-Users-bazar-Desktop-myprojs-stud-beta\assets")
out_dir = Path(r"C:\Users\bazar\Desktop\myprojs\stud_beta\stud_beta\stud_mobile\store_listing\graphics")
desk = Path(r"C:\Users\bazar\Desktop\stud_kg_play_graphics")
pack_graphics = Path(
    r"C:\Users\bazar\Desktop\myprojs\stud_beta\stud_beta\stud_mobile\store_listing\play_console_pack\graphics"
)
out_dir.mkdir(parents=True, exist_ok=True)
desk.mkdir(parents=True, exist_ok=True)
pack_graphics.mkdir(parents=True, exist_ok=True)

shot_map = {
    "screenshot_home.jpg": "phone_screenshot_1_home.jpg",
    "screenshot_tests.jpg": "phone_screenshot_2_tests.jpg",
    "screenshot_usmle.jpg": "phone_screenshot_3_usmle.jpg",
    "screenshot_profile.jpg": "phone_screenshot_4_profile.jpg",
    "screenshot_flashcards.jpg": "phone_screenshot_5_flashcards.jpg",
    "screenshot_session.jpg": "phone_screenshot_6_session.jpg",
    "screenshot_result.jpg": "phone_screenshot_7_result.jpg",
    "screenshot_rating.jpg": "phone_screenshot_8_rating.jpg",
}

target = (1080, 1920)
for src_name, dst_name in shot_map.items():
    src = assets / src_name
    if not src.exists():
        # keep existing processed file if source missing
        existing = out_dir / dst_name
        if existing.exists():
            print("keep", existing.name)
            continue
        print("missing", src)
        continue
    im = Image.open(src).convert("RGB")
    tw, th = target
    scale = max(tw / im.width, th / im.height)
    nw, nh = int(im.width * scale), int(im.height * scale)
    im2 = im.resize((nw, nh), Image.Resampling.LANCZOS)
    left = (nw - tw) // 2
    top = (nh - th) // 2
    im2 = im2.crop((left, top, left + tw, top + th))
    dst = out_dir / dst_name
    im2.save(dst, "JPEG", quality=90, optimize=True)
    print("shot", dst.name, im2.size, dst.stat().st_size)

for p in out_dir.glob("phone_screenshot_*.jpg"):
    shutil.copy2(p, desk / p.name)
    shutil.copy2(p, pack_graphics / p.name)

# refresh zip
root = Path(r"C:\Users\bazar\Desktop\myprojs\stud_beta\stud_beta\stud_mobile\store_listing")
pack = root / "play_console_pack"
zip1 = Path(r"C:\Users\bazar\Desktop\stud_kg_play_console_ALL.zip")
zip2 = root / "stud_kg_play_console_ALL.zip"
if zip1.exists():
    zip1.unlink()
if zip2.exists():
    zip2.unlink()
shutil.make_archive(str(zip1.with_suffix("")), "zip", pack)
shutil.copy2(zip1, zip2)

print("DONE screenshots:")
for p in sorted(desk.glob("phone_screenshot_*.jpg")):
    print(f"  {p.name}")
print("zip", zip1, zip1.stat().st_size)
