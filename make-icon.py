#!/usr/bin/env python3
"""Turn the supplied artwork into Android launcher icons + in-app images.

Source: icon-source.jpg (2048x2048, artwork centered with black margins).
Outputs:
  assets/icon.jpg                 384px, drawer / boot screen
  assets/icon-credits.jpg         800px, artwork + credits name band
  res/mipmap-*/ic_launcher.png    legacy launcher icons
  res/drawable-xxxhdpi/ic_launcher_foreground.png  adaptive-icon foreground
"""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os
import shutil

SRC = "icon-source.jpg"
NAME = "Abdulrahman Alief"

im = Image.open(SRC).convert("RGB")
# Artwork bounding box (measured): the rounded square inside black margins.
box = (341, 341, 1707, 1707)
art = im.crop(box)
print("artwork:", art.size)

os.makedirs("assets", exist_ok=True)
art.resize((384, 384), Image.LANCZOS).save("assets/icon.jpg", quality=86, optimize=True)

# --- credits version: name in a soft dark band at the bottom ---
cred = art.resize((1024, 1024), Image.LANCZOS).convert("RGBA")
band_h = 150
overlay = Image.new("RGBA", cred.size, (0, 0, 0, 0))
od = ImageDraw.Draw(overlay)
for y in range(band_h):
    alpha = int(215 * (y / band_h) ** 1.4)
    od.line([(0, 1024 - band_h + y), (1024, 1024 - band_h + y)],
            fill=(5, 6, 18, alpha))
cred = Image.alpha_composite(cred, overlay)
d = ImageDraw.Draw(cred)
font_small = ImageFont.truetype(
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 34)
font_name = ImageFont.truetype(
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 62)

def centered(text, font, y, fill):
    w = d.textlength(text, font=font)
    d.text(((1024 - w) / 2 + 2, y + 2), text, font=font, fill=(0, 0, 0, 200))
    d.text(((1024 - w) / 2, y), text, font=font, fill=fill)

centered("C R E D I T S", font_small, 1024 - 138, (200, 205, 230, 255))
centered(NAME, font_name, 1024 - 92, (245, 200, 119, 255))
cred.convert("RGB").resize((800, 800), Image.LANCZOS).save("assets/icon-credits.jpg", quality=86, optimize=True)
print("assets/icon.jpg + assets/icon-credits.jpg")

# --- legacy launcher icons ---
for folder, size in [("mipmap-mdpi", 48), ("mipmap-hdpi", 72),
                     ("mipmap-xhdpi", 96), ("mipmap-xxhdpi", 144),
                     ("mipmap-xxxhdpi", 192)]:
    path = os.path.join("res", folder)
    os.makedirs(path, exist_ok=True)
    art.resize((size, size), Image.LANCZOS).save(
        os.path.join(path, "ic_launcher.png"), optimize=True)
    print(folder, size)

# --- adaptive icon foreground: artwork inside the safe zone ---
fg_size, art_size = 432, 348  # 108dp canvas, artwork ~87dp, mask-safe
fg = Image.new("RGBA", (fg_size, fg_size), (0, 0, 0, 0))
inner = art.resize((art_size, art_size), Image.LANCZOS).convert("RGBA")
# round the artwork corners a touch so it blends with the mask
mask = Image.new("L", (art_size, art_size), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([0, 0, art_size - 1, art_size - 1],
                     radius=int(art_size * 0.20), fill=255)
mask = mask.filter(ImageFilter.GaussianBlur(1.2))
inner.putalpha(mask)
off = (fg_size - art_size) // 2
fg.alpha_composite(inner, (off, off))
os.makedirs("res/drawable-xxxhdpi", exist_ok=True)
fg.save("res/drawable-xxxhdpi/ic_launcher_foreground.png", optimize=True)
print("adaptive foreground 432px")

# The old vector foreground would clash with the PNG; remove it.
vec = "res/drawable/ic_launcher_foreground.xml"
if os.path.exists(vec):
    os.remove(vec)
    print("removed old vector foreground")
