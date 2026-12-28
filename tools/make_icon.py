"""Generate the rterminal source icon (1024x1024 PNG).

Usage: python tools/make_icon.py <output.png>
Then: npx tauri icon <output.png> -o src-tauri/icons
"""

from __future__ import annotations

import sys

from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024


def rounded_mask(radius: int) -> Image.Image:
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle((40, 40, SIZE - 40, SIZE - 40), radius=radius, fill=255)
    return mask


def gradient_background() -> Image.Image:
    top = (18, 28, 42)
    bottom = (7, 11, 17)
    image = Image.new("RGB", (SIZE, SIZE))
    pixels = image.load()
    for y in range(SIZE):
        t = y / (SIZE - 1)
        # Gentle diagonal sheen keeps the icon from looking flat.
        base = tuple(int(top[i] * (1 - t) + bottom[i] * t) for i in range(3))
        for x in range(SIZE):
            sheen = max(0.0, 1.0 - ((x - 250) ** 2 + (y - 140) ** 2) ** 0.5 / 720)
            boost = int(18 * sheen * sheen)
            pixels[x, y] = (
                min(255, base[0] + boost // 3),
                min(255, base[1] + boost),
                min(255, base[2] + boost + boost // 3),
            )
    return image


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: make_icon.py <output.png>")

    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    mask = rounded_mask(210)
    canvas.paste(gradient_background(), (0, 0), mask)

    draw = ImageDraw.Draw(canvas)
    # Faint grid dots.
    for gy in range(150, SIZE - 120, 92):
        for gx in range(150, SIZE - 120, 92):
            draw.ellipse((gx - 3, gy - 3, gx + 3, gy + 3), fill=(120, 180, 210, 24))

    frame = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    frame_draw = ImageDraw.Draw(frame)
    frame_draw.rounded_rectangle((40, 40, SIZE - 40, SIZE - 40), radius=210, outline=(78, 226, 255, 86), width=8)
    canvas = Image.alpha_composite(canvas, frame)

    # Terminal prompt: chevron and cursor, with a soft cyan glow.
    glow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cyan = (61, 224, 255, 255)
    chevron = [(296, 348), (492, 512), (296, 676)]
    gd.line(chevron, fill=cyan, width=104, joint="curve")
    for px, py in chevron:
        gd.ellipse((px - 52, py - 52, px + 52, py + 52), fill=cyan)
    gd.rounded_rectangle((596, 620, 770, 704), radius=42, fill=(185, 246, 255, 255))
    glow = glow.filter(ImageFilter.GaussianBlur(34))
    canvas = Image.alpha_composite(canvas, glow)

    fg = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    fd = ImageDraw.Draw(fg)
    fd.line(chevron, fill=(186, 247, 255, 255), width=84, joint="curve")
    for px, py in chevron:
        fd.ellipse((px - 42, py - 42, px + 42, py + 42), fill=(186, 247, 255, 255))
    fd.rounded_rectangle((596, 620, 770, 704), radius=42, fill=(76, 228, 255, 255))
    canvas = Image.alpha_composite(canvas, fg)

    # Re-apply the rounded mask so the glow never leaks outside the tile.
    final_mask = rounded_mask(210)
    alpha = canvas.getchannel("A")
    alpha = Image.composite(alpha, Image.new("L", (SIZE, SIZE), 0), final_mask)
    canvas.putalpha(alpha)

    canvas.save(sys.argv[1], "PNG")
    print(f"wrote {sys.argv[1]}")


if __name__ == "__main__":
    main()
