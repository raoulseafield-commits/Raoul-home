"""Original generative pieces for the Mi TV art screensaver (1920x1080). Each one is drawn from code, so they are ours."""
import math, os, random, sys
import numpy as np, cv2, cairocffi as cairo

W, H = 1920, 1080
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)

def hexc(h): h = h.lstrip('#'); return tuple(int(h[i:i+2], 16) / 255 for i in (0, 2, 4))
def surf(): s = cairo.ImageSurface(cairo.FORMAT_RGB24, W, H); return s, cairo.Context(s)
def to_np(s): a = np.frombuffer(s.get_data(), np.uint8).reshape(H, W, 4)[:, :, :3].copy(); return a
def grain(img, amt=7, seed=1):
    rng = np.random.default_rng(seed); n = rng.integers(-amt, amt + 1, (H, W, 1), dtype=np.int16)
    return np.clip(img.astype(np.int16) + n, 0, 255).astype(np.uint8)
def save(name, img): cv2.imwrite(f"{OUT}/{name}.jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 90]); print("made", name)
def noise(seed, scale):
    rng = np.random.default_rng(seed); small = rng.random((H // scale + 2, W // scale + 2)).astype(np.float32)
    return cv2.GaussianBlur(cv2.resize(small, (W, H), interpolation=cv2.INTER_CUBIC), (0, 0), scale / 3)

def aura(name, bg, blobs, seed):
    """Soft glowing colour fields."""
    random.seed(seed); s, c = surf(); c.set_source_rgb(*hexc(bg)); c.paint()
    q = cairo.ImageSurface(cairo.FORMAT_RGB24, W // 4, H // 4); qc = cairo.Context(q); qc.set_source_rgb(*hexc(bg)); qc.paint()
    for col in blobs * 2:
        x, y, r = random.uniform(0, W / 4), random.uniform(0, H / 4), random.uniform(90, 230)
        g = cairo.RadialGradient(x, y, 0, x, y, r); rr, gg, bb = hexc(col)
        g.add_color_stop_rgba(0, rr, gg, bb, 0.95); g.add_color_stop_rgba(1, rr, gg, bb, 0)
        qc.set_source(g); qc.paint()
    a = np.frombuffer(q.get_data(), np.uint8).reshape(H // 4, W // 4, 4)[:, :, :3].copy()
    a = cv2.GaussianBlur(a, (0, 0), 22); img = cv2.resize(a, (W, H), interpolation=cv2.INTER_CUBIC)
    save(name, grain(img, 9, seed))

def hills(name, sky, layers, sun=None, stars=False, snow=False, seed=3, trees=False):
    """Layered paper-cut landscape."""
    random.seed(seed); s, c = surf()
    g = cairo.LinearGradient(0, 0, 0, H)
    for i, col in enumerate(sky): g.add_color_stop_rgb(i / (len(sky) - 1), *hexc(col))
    c.set_source(g); c.paint()
    if stars:
        for _ in range(420):
            c.set_source_rgba(1, 1, 1, random.uniform(0.25, 0.95)); c.arc(random.uniform(0, W), random.uniform(0, H * 0.62), random.uniform(0.6, 2.1), 0, 7); c.fill()
    if sun:
        x, y, r, col = sun; rr, gg, bb = hexc(col)
        gl = cairo.RadialGradient(x, y, r * 0.9, x, y, r * 3.2); gl.add_color_stop_rgba(0, rr, gg, bb, 0.35); gl.add_color_stop_rgba(1, rr, gg, bb, 0)
        c.set_source(gl); c.paint(); c.set_source_rgb(rr, gg, bb); c.arc(x, y, r, 0, 7); c.fill()
    n = len(layers)
    for i, col in enumerate(layers):
        base = H * (0.46 + 0.5 * i / n); amp = 70 + 22 * i; ph = [random.uniform(0, 7) for _ in range(4)]; fr = [random.uniform(0.6, 1.5) for _ in range(4)]
        ys = [base + amp * (0.55 * math.sin(x / W * 6.283 * fr[0] + ph[0]) + 0.3 * math.sin(x / W * 6.283 * 2.3 * fr[1] + ph[1]) + 0.15 * math.sin(x / W * 6.283 * 5.1 * fr[2] + ph[2])) for x in range(0, W + 8, 8)]
        c.move_to(0, H)
        for k, y in enumerate(ys): c.line_to(k * 8, y)
        c.line_to(W, H); c.close_path(); c.set_source_rgb(*hexc(col)); c.fill()
        if trees and i >= n - 2:
            for _ in range(26):
                k = random.randrange(len(ys)); x = k * 8; y = ys[k]; h = random.uniform(70, 190)
                c.set_source_rgb(*hexc(col)); c.set_line_width(4); c.move_to(x, y + 6); c.line_to(x, y - h); c.stroke()
                for b in range(7):
                    by = y - h * (0.35 + 0.09 * b); L = h * (0.32 - 0.035 * b); d = 1 if b % 2 else -1
                    c.set_line_width(2.4); c.move_to(x, by); c.curve_to(x + d * L * 0.4, by - 6, x + d * L * 0.8, by - 22, x + d * L, by - 40); c.stroke()
    if snow:
        for _ in range(900):
            c.set_source_rgba(1, 1, 1, random.uniform(0.35, 0.95)); c.arc(random.uniform(0, W), random.uniform(0, H), random.uniform(1, 3.6), 0, 7); c.fill()
    save(name, grain(to_np(s), 8, seed))

def bauhaus(name, bg, pal, seed):
    random.seed(seed); s, c = surf(); c.set_source_rgb(*hexc(bg)); c.paint()
    cell = 216; ox = (W - cell * 8) / 2 + 96; oy = 0
    for gy in range(5):
        for gx in range(8):
            x, y = gx * cell + ox - 96, gy * cell + oy; col = hexc(random.choice(pal)); col2 = hexc(random.choice(pal)); k = random.randrange(6)
            c.save(); c.rectangle(x, y, cell, cell); c.clip()
            c.set_source_rgb(*col2); c.paint(); c.set_source_rgb(*col)
            if k == 0: c.arc(x + cell / 2, y + cell / 2, cell * 0.36, 0, 7); c.fill()
            elif k == 1: cx, cy = random.choice([(x, y), (x + cell, y), (x, y + cell), (x + cell, y + cell)]); c.arc(cx, cy, cell, 0, 7); c.fill()
            elif k == 2:
                for r in (0.46, 0.33, 0.2): c.set_source_rgb(*(col if r != 0.33 else col2)); c.arc(x + cell / 2, y + cell / 2, cell * r, 0, 7); c.fill()
            elif k == 3: c.move_to(x, y + cell); c.line_to(x + cell, y + cell); c.line_to(x + cell * random.choice([0, 1]), y); c.close_path(); c.fill()
            elif k == 4:
                for i in range(4): c.rectangle(x + i * cell / 4, y, cell / 8, cell); c.fill()
            else: c.arc(x + cell / 2, y + cell, cell / 2, math.pi, 0); c.fill(); c.arc(x + cell / 2, y + cell / 2, cell / 2, math.pi, 0); c.fill()
            c.restore()
    save(name, grain(to_np(s), 6, seed))

def flow(name, bg, pal, seed, swirl=1.0, n=2600, steps=170, width=1.6, alpha=0.55):
    """Thousands of strokes following an invisible current."""
    rng = np.random.default_rng(seed); s, c = surf(); c.set_source_rgb(*hexc(bg)); c.paint()
    f = (noise(seed, 220) * 2 + noise(seed + 1, 90) * 0.6) * math.pi * 2.2 * swirl
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    for i in range(n):
        x, y = rng.uniform(-40, W + 40), rng.uniform(-40, H + 40); col = hexc(pal[int(rng.integers(len(pal)))])
        c.set_source_rgba(*col, alpha * rng.uniform(0.5, 1)); c.set_line_width(width * rng.uniform(0.6, 2.4)); c.move_to(x, y)
        for _ in range(int(steps * rng.uniform(0.3, 1))):
            xi, yi = int(min(max(x, 0), W - 1)), int(min(max(y, 0), H - 1)); a = f[yi, xi]
            x += math.cos(a) * 5; y += math.sin(a) * 5; c.line_to(x, y)
            if x < -60 or x > W + 60 or y < -60 or y > H + 60: break
        c.stroke()
    save(name, grain(to_np(s), 6, seed))

def contours(name, bg, line, accent, seed):
    f = noise(seed, 260) * 0.75 + noise(seed + 5, 110) * 0.25; f = (f - f.min()) / (f.max() - f.min())
    img = np.zeros((H, W, 3), np.uint8); img[:] = [int(v * 255) for v in hexc(bg)[::-1]]
    lv = np.linspace(0.06, 0.96, 24)
    for i, t in enumerate(lv):
        m = (f > t).astype(np.uint8); cs, _ = cv2.findContours(m, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
        col = hexc(accent if i % 6 == 3 else line)[::-1]
        cv2.drawContours(img, cs, -1, [int(v * 255) for v in col], 3 if i % 6 == 3 else 2, cv2.LINE_AA)
    save(name, grain(img, 6, seed))

def rain_city(name, seed):
    random.seed(seed); s, c = surf(); g = cairo.LinearGradient(0, 0, 0, H)
    for i, col in enumerate(["#0b1026", "#1b1f4b", "#3b2a6b"]): g.add_color_stop_rgb(i / 2, *hexc(col))
    c.set_source(g); c.paint(); pal = ["#ff5fa2", "#7b4fd0", "#41c7ff", "#ffd166", "#f2c6e0"]
    q = cairo.ImageSurface(cairo.FORMAT_RGB24, W, H); qc = cairo.Context(q); qc.set_source_rgb(0, 0, 0); qc.paint()
    for _ in range(150):
        x, y = random.uniform(0, W), random.uniform(H * 0.25, H * 0.78); r = random.uniform(8, 46); col = hexc(random.choice(pal))
        qc.set_source_rgba(*col, random.uniform(0.35, 0.9)); qc.arc(x, y, r, 0, 7); qc.fill()
    glow = cv2.GaussianBlur(np.frombuffer(q.get_data(), np.uint8).reshape(H, W, 4)[:, :, :3].copy(), (0, 0), 9)
    # buildings
    x = 0
    while x < W:
        w = random.uniform(70, 190); h = random.uniform(H * 0.18, H * 0.5); c.set_source_rgb(0.03, 0.03, 0.08); c.rectangle(x, H * 0.8 - h, w, h + H); c.fill(); x += w + random.uniform(0, 16)
    base = to_np(s); img = cv2.add(base, glow)
    # wet street reflection
    img[int(H * 0.8):] = cv2.GaussianBlur(cv2.flip(img[int(H * 0.6):int(H * 0.8)], 0), (1, 61), 0)[:H - int(H * 0.8)] // 2 + img[int(H * 0.8):] // 3
    ov = img.copy()
    for _ in range(1300):
        x, y = random.uniform(-100, W), random.uniform(-50, H); L = random.uniform(18, 60)
        cv2.line(ov, (int(x), int(y)), (int(x + L * 0.22), int(y + L)), (235, 225, 215), 1, cv2.LINE_AA)
    save(name, grain(cv2.addWeighted(ov, 0.4, img, 0.6, 0), 7, seed))

def rings(name, bg, pal, seed):
    """Overlapping translucent discs, after the orphist colour wheels."""
    random.seed(seed); s, c = surf(); c.set_source_rgb(*hexc(bg)); c.paint()
    for _ in range(9):
        x, y, R = random.uniform(150, W - 150), random.uniform(120, H - 120), random.uniform(170, 420); a0 = random.uniform(0, 7)
        for k in range(5):
            r = R * (1 - k * 0.19)
            for q in range(4):
                c.set_source_rgba(*hexc(random.choice(pal)), 0.78); c.move_to(x, y); c.arc(x, y, r, a0 + q * math.pi / 2, a0 + (q + 1) * math.pi / 2); c.close_path(); c.fill()
    save(name, grain(to_np(s), 7, seed))

aura("mitv_aura_dawn", "#2b1a3f", ["#ff8fab", "#ffb347", "#c9b6ff", "#ff5fa2", "#ffd9a0"], 11)
aura("mitv_aura_midnight", "#070b1e", ["#3a2aa8", "#7b4fd0", "#1e6fd9", "#e0609b", "#0e2a6b"], 12)
aura("mitv_aura_mist", "#c9cfd6", ["#e9e4dc", "#9fb3c8", "#f2c6e0", "#b7c4b1", "#ffffff"], 13)
hills("mitv_paper_sunset", ["#ffb37a", "#ff7d6e", "#c7508a"], ["#a8457f", "#7c3a78", "#55306b", "#35224f", "#1c1533"], sun=(1380, 400, 110, "#fff1c9"), seed=21)
hills("mitv_paper_moon", ["#060a1f", "#101a45", "#27306e"], ["#1d2659", "#161d49", "#101538", "#0a0e27", "#05070f"], sun=(520, 300, 84, "#f4f1e4"), stars=True, seed=22)
hills("mitv_paper_snow", ["#b9c8d8", "#dfe6ee", "#f4f1ee"], ["#cfd9e4", "#b5c3d3", "#93a6bb", "#6f859d", "#4b6079"], snow=True, seed=23)
hills("mitv_pumpkin_moon", ["#12081f", "#3b1340", "#8f2f3a"], ["#4a1638", "#2e0f2b", "#1b0a1d", "#0d0510", "#050207"], sun=(1420, 330, 150, "#ff9a2e"), stars=True, trees=True, seed=24)
hills("mitv_paper_meadow", ["#8fd3f4", "#c8ecf5", "#fdf3c8"], ["#9bd08a", "#72b874", "#4f9c66", "#34805a", "#1f5f4b"], sun=(420, 250, 90, "#fff6cf"), seed=25)
bauhaus("mitv_bauhaus_day", "#f3ead7", ["#e4572e", "#17202a", "#f3ead7", "#2e86ab", "#f6ae2d"], 31)
bauhaus("mitv_bauhaus_dusk", "#1a1423", ["#f2c6e0", "#7b4fd0", "#e0609b", "#1a1423", "#ffb347"], 32)
flow("mitv_current_storm", "#0a0e1a", ["#2d4a7a", "#8fb4e8", "#e8eef7", "#5b6f95", "#f2c6e0"], 41, swirl=1.5, n=3000)
flow("mitv_current_rain", "#111a22", ["#3fa7a3", "#7fd1c7", "#d9f2ee", "#2a6f7f", "#f6ae2d"], 42, swirl=0.6, n=2600, width=1.3)
flow("mitv_current_gold", "#f4ecdf", ["#e4572e", "#f6ae2d", "#17202a", "#c7508a", "#2e86ab"], 43, swirl=1.0, n=2200, alpha=0.7)
contours("mitv_contours_fog", "#e7e3da", "#6f7a80", "#e0609b", 51)
contours("mitv_contours_night", "#0d1022", "#4b55a8", "#ffb347", 52)
rain_city("mitv_neon_rain", 61)
rings("mitv_colour_wheels", "#f3ead7", ["#e4572e", "#f6ae2d", "#2e86ab", "#7b4fd0", "#e0609b", "#3fa7a3", "#17202a"], 71)
rings("mitv_colour_wheels_night", "#0b0d1c", ["#7b4fd0", "#e0609b", "#f2c6e0", "#41c7ff", "#ffb347", "#1e2a6b"], 72)
