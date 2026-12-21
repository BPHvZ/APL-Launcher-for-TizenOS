"""APL Launcher's logo, at the size and in the form each platform wants.

The sources are in tools/brand (the logos made for aplsuite.com):
    icon-1024.png        the icon: the A in five metal bars, the middle one lit in red, on a dark tile
    icon-16/32.png       the same, redrawn pixel by pixel for 16 and 32 px (Windows)
    mark-launcher.png    the A alone, transparent (twice smaller than in the icon: 286 px wide there, 572 here)
    mark-tv.png          APL TV's mark alone, transparent
    banner-320x180.png   the Android TV banner: the A and "APL Launcher"
launcher/icon.png is the 512 px icon (Samsung, the Setup, the Homebrew Channel, LG's 80 and 130 px icons) and
launcher/images/mark.png the A alone (LG's splash).

    python tools/brand.py      makes again what is kept in the repository from these sources: APL TV's tile
                               (launcher/images/apps/apltv2-tile.png) and its logo for tools/art (tools/art/logos/apltv.png)

tools/make-android.py uses it at each build for the Android icons: the adaptive icon (background, foreground and
monochrome layers, so that a phone's launcher cuts it to its own shape instead of shrinking a square into a
circle), the plain icons for Android 7 and older, the banners, and the Home Button's (the icon with a small house).
"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRAND = os.path.join(ROOT, "tools", "brand")
FONTS = os.path.join(ROOT, "launcher", "fonts")
RED = (221, 37, 32)            # the lit bar
TILE = (21, 21, 24)            # the icon's dark, at its top corners
HOUSE_BLUE = (10, 132, 255)    # the Home Button's badge


def src(name):
    return Image.open(os.path.join(BRAND, name)).convert("RGBA")


def font(weight, size):
    return ImageFont.truetype(os.path.join(FONTS, "InterDisplay-%s.woff2" % weight), size)


# ---------- the icon's background, without the A ----------
# A soft light from the middle of the top edge: the colour depends only on the distance to that point. It is
# read from the icon itself, around the A, so that the background layer and the icon are the same dark.
_table = None


def _light_table():
    global _table
    if _table is None:
        ic = np.asarray(src("icon-1024.png").convert("RGB"), dtype=np.float64)
        yy, xx = np.mgrid[0:1024, 0:1024]
        d = np.hypot(xx - 512.0, yy).astype(int)
        far = ~((xx > 150) & (xx < 874) & (yy > 150) & (yy < 874))
        n = np.bincount(d[far], minlength=1500).astype(np.float64)
        rows = []
        for c in range(3):
            s = np.bincount(d[far], weights=ic[..., c][far], minlength=1500)
            ok = n > 0
            v = np.interp(np.arange(1500), np.nonzero(ok)[0], s[ok] / n[ok])
            rows.append(np.convolve(np.pad(v, 12, mode="edge"), np.ones(25) / 25.0, mode="valid"))
        _table = np.stack(rows, axis=1)
    return _table


def background(w, h, box=None, seed=1):
    """The icon's background over w x h. box = (x0, y0, x1, y1): where the 1024 px icon would be on this canvas
    (default: all of it). Outside the box the light goes on as it does at the box's edges."""
    x0, y0, x1, y1 = box or (0, 0, w, h)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64)
    ix = np.clip((xx + 0.5 - x0) * 1024.0 / (x1 - x0), 0, 1023)
    iy = np.clip((yy + 0.5 - y0) * 1024.0 / (y1 - y0), 0, 1023)
    d = np.hypot(ix - 512.0, iy)
    t = _light_table()
    out = np.stack([np.interp(d, np.arange(len(t)), t[:, c]) for c in range(3)], axis=-1)
    out += np.random.RandomState(seed).uniform(-0.5, 0.5, out.shape)       # no bands in so little dark
    return Image.fromarray(np.clip(np.round(out), 0, 255).astype(np.uint8), "RGB").convert("RGBA")


# ---------- the Home Button's badge: a small house on blue ----------
def house_badge(img, cx, cy, size, ring=0, ring_colour=TILE):
    """A blue disc of diameter size, centred on (cx, cy), with a white house; ring: a gap of that many pixels around
    it in ring_colour (None: transparent), so that it stands out from the A under it."""
    big = 4                                                    # drawn 4 times larger, then reduced: smooth edges
    W, H = img.size
    layer = Image.new("RGBA", (W * big, H * big), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    r = size * big / 2.0
    X, Y = cx * big, cy * big
    if ring:
        R = r + ring * big
        d.ellipse((X - R, Y - R, X + R, Y + R), fill=(ring_colour + (255,)) if ring_colour else (0, 0, 0, 255))
    d.ellipse((X - r, Y - r, X + r, Y + r), fill=HOUSE_BLUE + (255,))
    k = 2 * r / 100.0
    white = (255, 255, 255, 255)
    d.polygon([(X - 27 * k, Y - 1 * k), (X, Y - 27 * k), (X + 27 * k, Y - 1 * k)], fill=white)
    d.rectangle((X - 18 * k, Y - 4 * k, X + 18 * k, Y + 24 * k), fill=white)
    d.rectangle((X - 6 * k, Y + 8 * k, X + 6 * k, Y + 24 * k), fill=HOUSE_BLUE + (255,))
    layer = layer.resize((W, H), Image.LANCZOS)
    out = img.copy()
    if ring and ring_colour is None:                           # a transparent gap: cut it out first
        R = (r + ring * big) / big
        hole = Image.new("L", (W * big, H * big), 0)
        ImageDraw.Draw(hole).ellipse((X - R * big, Y - R * big, X + R * big, Y + R * big), fill=255)
        hole = hole.resize((W, H), Image.LANCZOS)
        a = np.asarray(out.getchannel("A"), dtype=np.float64) * (1 - np.asarray(hole, dtype=np.float64) / 255.0)
        out.putalpha(Image.fromarray(np.round(a).astype(np.uint8), "L"))
    out.alpha_composite(layer)
    return out


# ---------- Android ----------
# An adaptive icon is 108 x 108 dp; the phone or TV shows the middle 72 x 72 dp, cut to its shape (circle, squircle,
# rounded square), and only the middle 66 dp circle is always seen. The A takes the same share of the 72 dp as in
# the icon (572 of 1024 px): 40 dp, its corners at 28 dp from the centre, inside that circle.
def adaptive(size, home=False):
    """(background, foreground, monochrome) for a 108 dp canvas of size x size px."""
    v0, v1 = size / 6.0, size * 5 / 6.0                       # the visible 72 dp
    bg = background(size, size, (v0, v0, v1, v1))
    mark = src("mark-launcher.png")
    w = (v1 - v0) * 572.0 / 1024
    m = mark.resize((max(1, int(round(w))), max(1, int(round(w * mark.size[1] / mark.size[0])))), Image.LANCZOS)
    fg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    fg.alpha_composite(m, (int(round(size / 2.0 - m.size[0] / 2.0)), int(round(size / 2.0 - m.size[1] / 2.0))))
    # The monochrome layer (Android 13+ themed icons): the A's shape alone, the phone colours it. Without the red glow.
    a = np.asarray(fg.getchannel("A"), dtype=np.float64)
    mono = Image.new("RGBA", (size, size), (255, 255, 255, 0))
    mono.putalpha(Image.fromarray(np.clip((a - 96) * 255.0 / 140, 0, 255).astype(np.uint8), "L"))
    if home:
        dp = size / 108.0
        c = size / 2.0 + 14.5 * dp
        fg = house_badge(fg, c, c, 20 * dp, ring=1.6 * dp, ring_colour=None)
        mono = _mono_badge(mono, c, c, 20 * dp, 1.6 * dp)
    return bg, fg, mono


def _mono_badge(mono, cx, cy, size, ring):
    """The badge for the monochrome layer: a gap, a white disc, the house cut out of it."""
    big = 4
    W, H = mono.size
    X, Y, r = cx * big, cy * big, size * big / 2.0
    R = r + ring * big
    k = 2 * r / 100.0
    hole = Image.new("L", (W * big, H * big), 0)
    ImageDraw.Draw(hole).ellipse((X - R, Y - R, X + R, Y + R), fill=255)
    disc = Image.new("L", (W * big, H * big), 0)
    d = ImageDraw.Draw(disc)
    d.ellipse((X - r, Y - r, X + r, Y + r), fill=255)
    d.polygon([(X - 27 * k, Y - 1 * k), (X, Y - 27 * k), (X + 27 * k, Y - 1 * k)], fill=0)
    d.rectangle((X - 18 * k, Y - 4 * k, X + 18 * k, Y + 24 * k), fill=0)
    d.rectangle((X - 6 * k, Y + 8 * k, X + 6 * k, Y + 24 * k), fill=255)
    hole = np.asarray(hole.resize((W, H), Image.LANCZOS), dtype=np.float64) / 255.0
    disc = np.asarray(disc.resize((W, H), Image.LANCZOS), dtype=np.float64)
    a = np.asarray(mono.getchannel("A"), dtype=np.float64) * (1 - hole)
    a = np.maximum(a, disc)
    out = Image.new("RGBA", (W, H), (255, 255, 255, 0))
    out.putalpha(Image.fromarray(np.clip(np.round(a), 0, 255).astype(np.uint8), "L"))
    return out


def legacy(size, home=False):
    """The plain square icon (Android 7 and older, and launchers without adaptive icons)."""
    ic = src("icon-1024.png")
    if home:
        ic = house_badge(ic, 1024 * 0.79, 1024 * 0.79, 1024 * 0.31, ring=14)
    return ic.resize((size, size), Image.LANCZOS)


# The banners: 320 x 180 px, the size Android TV shows them at (160 x 90 dp on a 1080p screen, xhdpi).
# The A on the left, as in banner-320x180.png: 71 px wide from x = 31, centred on y = 90.
def _banner_bg():
    """banner-320x180.png's background without the A and the text: its own light, read around them."""
    b = np.asarray(src("banner-320x180.png").convert("RGB"), dtype=np.float64)
    yy, xx = np.mgrid[0:180, 0:320]
    keep = ~(((xx >= 24) & (xx <= 110) & (yy >= 46) & (yy <= 134)) | ((xx >= 108) & (xx <= 296) & (yy >= 72) & (yy <= 108)))
    best = None
    for cx in range(0, 321, 10):                               # where is the light? the point that explains it best
        for cy in range(-160, 181, 10):
            d = np.hypot(xx - cx, yy - cy).astype(int)[keep]
            n = np.bincount(d).astype(np.float64)
            s = np.bincount(d, weights=b[..., 0][keep])
            s2 = np.bincount(d, weights=b[..., 0][keep] ** 2)
            ok = n > 0
            err = (s2[ok] - s[ok] ** 2 / n[ok]).sum()
            if best is None or err < best[0]:
                best = (err, cx, cy)
    _, cx, cy = best
    d_all = np.hypot(xx - cx, yy - cy)
    d = d_all.astype(int)
    out = np.zeros((180, 320, 3))
    for c in range(3):
        n = np.bincount(d[keep], minlength=d.max() + 1).astype(np.float64)
        s = np.bincount(d[keep], weights=b[..., c][keep], minlength=d.max() + 1)
        ok = n > 0
        v = np.interp(np.arange(d.max() + 1), np.nonzero(ok)[0], s[ok] / n[ok])
        v = np.convolve(np.pad(v, 6, mode="edge"), np.ones(13) / 13.0, mode="valid")
        out[..., c] = np.interp(d_all, np.arange(len(v)), v)
    out += np.random.RandomState(2).uniform(-0.5, 0.5, out.shape)
    return Image.fromarray(np.clip(np.round(out), 0, 255).astype(np.uint8), "RGB").convert("RGBA")


def _words(draw, x, y_mid, parts, cap):
    """Draws [(text, weight, colour)] one after the other, the capitals cap px high and centred on y_mid."""
    size = cap / 0.727                                         # Inter's capitals: 0.727 of the size
    f0 = font(parts[0][1], int(round(size)))
    top = f0.getbbox("H")[1]
    y = y_mid - cap / 2.0 - top
    for text, weight, colour in parts:
        f = font(weight, int(round(size)))
        draw.text((x, y), text, font=f, fill=colour)
        x += draw.textlength(text, font=f)
    return x


def banner(home=False):
    if not home:
        return src("banner-320x180.png")
    img = _banner_bg()
    mark = src("mark-launcher.png").resize((71, 72), Image.LANCZOS)
    img.alpha_composite(mark, (31, 54))
    img = house_badge(img, 31 + 71 * 0.84, 54 + 72 * 0.84, 26, ring=2)
    d = ImageDraw.Draw(img)
    parts = [("APL ", "Bold", (255, 255, 255)), ("Home Button", "Regular", (228, 228, 232))]
    cap = 20.0
    while True:                                                # as large as "APL Launcher", if it fits before x = 300
        size = cap / 0.727
        width = sum(d.textlength(t, font=font(wt, int(round(size)))) for t, wt, _ in parts)
        if 116 + width <= 300 or cap <= 12:
            break
        cap -= 0.5
    _words(d, 116, 90, parts, cap)
    return img


# ---------- APL TV, in the launcher's catalog ----------
APLTV_BG = (22, 22, 25)


def apltv_logo(height):
    """APL TV's mark and "APL TV", white on transparent, height px high (the mark's height)."""
    mark = src("mark-tv.png")
    mw = int(round(mark.size[0] * height / float(mark.size[1])))
    cap = height * 0.38
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    size = cap / 0.727
    parts = [("APL ", "Bold", (255, 255, 255, 255)), ("TV", "Regular", (232, 232, 236, 255))]
    tw = sum(probe.textlength(t, font=font(wt, int(round(size)))) for t, wt, _ in parts)
    gap = int(round(height * 0.24))
    img = Image.new("RGBA", (mw + gap + int(tw) + 4, height), (0, 0, 0, 0))
    img.alpha_composite(mark.resize((mw, height), Image.LANCZOS), (0, 0))
    _words(ImageDraw.Draw(img), mw + gap, height / 2.0, parts, cap)
    return img.crop(img.getbbox())


def apltv_tile():
    """500 x 300, the logo on a plain dark (the launcher cuts the logo out of a plain background for the Large Logo
    and Sheets of Light backgrounds)."""
    tile = Image.new("RGBA", (500, 300), APLTV_BG + (255,))
    logo = apltv_logo(126)
    tile.alpha_composite(logo, ((500 - logo.size[0]) // 2, (300 - logo.size[1]) // 2))
    return tile.convert("RGB")


if __name__ == "__main__":
    apltv_tile().save(os.path.join(ROOT, "launcher", "images", "apps", "apltv2-tile.png"), optimize=True)
    apltv_logo(285).save(os.path.join(ROOT, "tools", "art", "logos", "apltv.png"), optimize=True)
    print("launcher/images/apps/apltv2-tile.png and tools/art/logos/apltv.png made")
