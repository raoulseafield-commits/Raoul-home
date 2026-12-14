"""Hand-picked public domain masterpieces from Wikimedia Commons -> ci-out/art (jpg + index.json with mood)."""
import json, os, re, urllib.request, urllib.parse
OUT = "ci-out/art"; os.makedirs(OUT, exist_ok=True)
UA = {"User-Agent": "MiTV-personal-launcher/1.0 (home TV screensaver; github raoulseafield-commits)"}
PICKS = [
 ("Kandinsky Composition VIII 1923", "sunny", "Wassily Kandinsky"),
 ("Kandinsky Composition VII 1913", "storm", "Wassily Kandinsky"),
 ("Kandinsky Yellow-Red-Blue 1925", "sunny", "Wassily Kandinsky"),
 ("Kandinsky Composition X 1939", "night", "Wassily Kandinsky"),
 ("Kandinsky Several Circles 1926", "night", "Wassily Kandinsky"),
 ("Kandinsky Improvisation 31 Sea Battle", "rain", "Wassily Kandinsky"),
 ("Kandinsky Transverse Line 1923", "cloudy", "Wassily Kandinsky"),
 ("Kandinsky Blue Mountain 1908", "cloudy", "Wassily Kandinsky"),
 ("Franz Marc The Large Blue Horses", "cloudy", "Franz Marc"),
 ("Franz Marc Fighting Forms 1914", "storm", "Franz Marc"),
 ("Franz Marc Deer in the Forest II", "fog", "Franz Marc"),
 ("Franz Marc The Fox 1913", "sunny", "Franz Marc"),
 ("Paul Klee Ad Parnassum", "sunny", "Paul Klee"),
 ("Paul Klee Fire in the Evening", "night", "Paul Klee"),
 ("Paul Klee Castle and Sun", "sunny", "Paul Klee"),
 ("Paul Klee Red Balloon 1922", "cloudy", "Paul Klee"),
 ("Paul Klee Insula dulcamara", "fog", "Paul Klee"),
 ("Paul Klee Fish Magic", "night", "Paul Klee"),
 ("Edvard Munch The Sun 1911", "sunny", "Edvard Munch"),
 ("Boccioni The City Rises", "storm", "Umberto Boccioni"),
 ("Robert Delaunay Circular Forms Sun", "sunny", "Robert Delaunay"),
 ("Robert Delaunay Rythme Joie de vivre", "sunny", "Robert Delaunay"),
 ("Mondrian Broadway Boogie Woogie", "sunny", "Piet Mondrian"),
 ("Mondrian Composition with Red Blue and Yellow 1930", "cloudy", "Piet Mondrian"),
 ("Malevich Suprematist Composition 1916", "snow", "Kazimir Malevich"),
 ("Malevich Suprematism 1915", "snow", "Kazimir Malevich"),
 ("August Macke Lady in a Green Jacket", "sunny", "August Macke"),
 ("August Macke Promenade 1913", "sunny", "August Macke"),
 ("Signac The Port of Saint-Tropez", "sunny", "Paul Signac"),
 ("Signac Grand Canal Venice", "fog", "Paul Signac"),
 ("Egon Schiele Four Trees 1917", "halloween", "Egon Schiele"),
 ("Hilma af Klint The Swan No. 17", "night", "Hilma af Klint"),
 ("Theo van Doesburg Counter-Composition", "cloudy", "Theo van Doesburg"),
 ("El Lissitzky Proun", "rain", "El Lissitzky"),
 ("Juan Gris Still Life with Checked Tablecloth", "cloudy", "Juan Gris"),
 ("Hokusai Kajikazawa in Kai Province", "rain", "Katsushika Hokusai"),
]
import time
def get(u):
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=40) as r:
                data = r.read(); time.sleep(2.5); return data
        except urllib.error.HTTPError as e:
            if e.code != 429: raise
            time.sleep(15 * (attempt + 1))
    raise Exception("rate limited")
index = []
for q, mood, artist in PICKS:
    url = ("https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=10"
           "&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=1920&gsrsearch=" + urllib.parse.quote(q + " filetype:bitmap"))
    try:
        pages = sorted(json.loads(get(url)).get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 99))
    except Exception as e:
        print("search failed", q, e); continue
    best = None
    for p in pages:
        ii = (p.get("imageinfo") or [{}])[0]
        w, h = ii.get("width", 0), ii.get("height", 0)
        lic = ii.get("extmetadata", {}).get("LicenseShortName", {}).get("value", "")
        if w < 1500 or not h or w / h < 0.98: continue
        if "Public domain" not in lic and "PD" not in lic and "CC0" not in lic: continue
        t = p["title"].lower()
        if any(x in t for x in ["detail", "frame", "museum", "gallery", "exhibition", "room", "photo of"]): continue
        best = (p, ii); break
    if not best: print("no match", q); continue
    p, ii = best
    slug = re.sub(r"[^a-z0-9]+", "_", q.lower()).strip("_")[:40]
    try:
        open(f"{OUT}/{slug}.jpg", "wb").write(get(ii["thumburl"]))
    except Exception as e:
        print("dl failed", q, e); continue
    index.append({"id": slug, "title": q, "artist": artist, "mood": mood, "file": f"art/{slug}.jpg", "source": p["title"], "w": ii["width"], "h": ii["height"]})
    print("ok", mood, q, "->", p["title"])
json.dump(index, open(f"{OUT}/index.json", "w"), indent=1)
print(len(index), "masterpieces")
