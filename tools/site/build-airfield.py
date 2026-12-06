#!/usr/bin/env python3
"""Build the airfield map from public data.

  python3 tools/site/build-airfield.py [--refresh]

Downloads (cached in tools/site/cache/, --refresh re-downloads):
  * OpenStreetMap features in the site bounding box (Overpass API). (c)
    OpenStreetMap contributors, ODbL.
  * USDA NAIP orthoimagery from the USGS National Map image service (public
    domain): true colour for the ground, near-infrared for finding trees.

Writes:
  public/maps/airfield/far.jpg    whole site, ground texture
  public/maps/airfield/near.jpg   1 km around the launch point, finer
  src/maps/airfield/site.json     buildings, trees, towers, wires, poles... in
                                  local metres: pad (north, west) from the
                                  launch point, heights in metres
"""
import base64
import io
import json
import math
import os
import sys
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, 'tools', 'site', 'cache')
OUT_IMG = os.path.join(ROOT, 'public', 'maps', 'airfield')
OUT_JSON = os.path.join(ROOT, 'src', 'maps', 'airfield', 'site.json')
REFRESH = '--refresh' in sys.argv
UA = 'HadronFlightSimulator/1.0 (site build script)'

# Site bounding box (from the test team) and the launch point.
NORTH, WEST = 30.65110559706103, -96.49509982212226
SOUTH, EAST = 30.626182809993225, -96.46630564168812
LAUNCH = (30.63790648224633, -96.48187857151954)
# Ground imagery layers: (name, half-size [m] around the launch point, px).
# NAIP here is 0.3-0.6 m; the finest layer covers where flights happen.
LAYERS = [('mid', 600.0, 2048), ('near', 256.0, 2048)]

# Local tangent plane at the launch point (metres per degree, WGS84).
PHI = math.radians(LAUNCH[0])
M_LAT = 111132.92 - 559.82 * math.cos(2 * PHI) + 1.175 * math.cos(4 * PHI)
M_LON = 111412.84 * math.cos(PHI) - 93.5 * math.cos(3 * PHI)


def local(lat, lon):
    """(lat, lon) -> pad (north, west) [m] from the launch point."""
    return ((lat - LAUNCH[0]) * M_LAT, -(lon - LAUNCH[1]) * M_LON)


def fetch(name, url, data=None):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name)
    if REFRESH or not os.path.exists(path):
        print('fetch', name)
        req = urllib.request.Request(url, data=data, headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=300) as r:
            body = r.read()
        with open(path, 'wb') as f:
            f.write(body)
    with open(path, 'rb') as f:
        return f.read()


NAIP = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage'


def naip(name, south, west, north, east, px, bands=None, fmt='jpg'):
    """Lat/lon-linear (EPSG:4326) image of a box. Over a few km that is a
    plain north-up map in local metres."""
    q = {
        'bbox': f'{west},{south},{east},{north}', 'bboxSR': 4326, 'imageSR': 4326,
        'size': f'{px[0]},{px[1]}', 'format': fmt, 'f': 'image', 'interpolation': 'RSP_BilinearInterpolation',
    }
    if bands:
        q['bandIds'] = bands
    if fmt == 'jpg':
        q['compressionQuality'] = 90
    return Image.open(io.BytesIO(fetch(name, NAIP + '?' + urllib.parse.urlencode(q)))).convert('RGB')


def overpass():
    q = f'[out:json][timeout:180];nwr({SOUTH},{WEST},{NORTH},{EAST});out geom;'
    body = fetch('osm.json', 'https://overpass-api.de/api/interpreter', urllib.parse.urlencode({'data': q}).encode())
    return json.loads(body)


def box_size(south, west, north, east):
    return ((east - west) * M_LON, (north - south) * M_LAT)  # (east-west width, north-south depth) [m]


def box(a, k):
    """k x k box mean with edge padding."""
    p = k // 2
    c = np.pad(np.pad(a.astype(np.float64), p, mode='edge').cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)


def canopy_mask(nir_img):
    """Tree canopy from NAIP near-infrared: vegetation (NDVI) that is either
    textured and not bright (crowns, unlike mowed grass) or very dark (shaded
    or evergreen crowns). 1 px = ~1 m."""
    im = np.asarray(nir_img).astype(np.float32)
    nir, r, g = im[..., 0], im[..., 1], im[..., 2]
    ndvi = box((nir - r) / (nir + r + 1e-3), 3)
    vis = box(g, 3)
    m = box(g, 5)
    texture = np.sqrt(np.maximum(box(g * g, 5) - m * m, 0))
    mask = ((ndvi > 0.22) & ((texture > 5) | (ndvi > 0.32)) & (vis < 140)) | ((vis < 100) & (ndvi > 0.04))
    mask = box(mask, 3) > 0.5
    # Opening: drop blobs smaller than ~3 m (pasture speckle).
    mask = box(box(mask, 3) > 0.99, 3) > 0.01
    # Depth inside the canopy (erosion steps survived), for crown size.
    depth = np.zeros(mask.shape, np.int8)
    cur = mask.copy()
    for _ in range(4):
        depth += cur
        cur = box(cur, 3) > 0.99
    return mask, depth


def place_trees(mask, depth, exclude, rng):
    """Jittered grid inside the canopy -> [(north, west, height, radius)]."""
    h, w = mask.shape
    trees = []
    for spacing, rmin, rmax in ((4.5, 0, 700), (6.5, 700, 1e9)):
        ys = np.arange(spacing / 2, h, spacing)
        xs = np.arange(spacing / 2, w, spacing)
        for y in ys:
            for x in xs:
                py = int(min(h - 1, max(0, y + rng.uniform(-0.35, 0.35) * spacing)))
                px = int(min(w - 1, max(0, x + rng.uniform(-0.35, 0.35) * spacing)))
                if not mask[py, px]:
                    continue
                lat = NORTH - (py + 0.5) / h * (NORTH - SOUTH)
                lon = WEST + (px + 0.5) / w * (EAST - WEST)
                n, wst = local(lat, lon)
                dist = math.hypot(n, wst)
                if not (rmin <= dist < rmax) or exclude(n, wst):
                    continue
                radius = min(1.5 + 0.55 * depth[py, px], 3.6) * math.sqrt(spacing / 4.5)
                height = 3.5 + radius * 1.9 + rng.uniform(0, 3)
                trees.append((n, wst, height, radius))
    return trees


def ring_local(geom):
    return [local(p['lat'], p['lon']) for p in geom]


def area(poly):
    return 0.5 * abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1])))


def centroid(poly):
    n = sum(p[0] for p in poly) / len(poly)
    w = sum(p[1] for p in poly) / len(poly)
    return n, w


def inside_poly(pt, poly):
    x, y = pt
    inside = False
    for (x1, y1), (x2, y2) in zip(poly, poly[1:] + poly[:1]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-12) + x1:
            inside = not inside
    return inside


def building_height(tags, a):
    """OSM rarely has heights here: tags first, then a guess from the type
    and footprint (RELLIS academic/industrial buildings are 1-3 storeys)."""
    for key in ('height', 'building:height'):
        try:
            return float(str(tags[key]).split()[0])
        except (KeyError, ValueError):
            pass
    if 'building:levels' in tags:
        try:
            return float(tags['building:levels']) * 3.6 + 1.0
        except ValueError:
            pass
    kind = tags.get('building', 'yes')
    if kind in ('shed', 'garage', 'roof', 'kiosk'):
        return 3.5
    if a > 6000:
        return 12.0
    if a > 2000:
        return 9.0
    if kind in ('university', 'college', 'chapel', 'office'):
        return 8.0
    return 5.5


def process_osm(osm):
    out = {'buildings': [], 'tanks': [], 'water': [], 'powerTowers': [], 'powerLines': [], 'poles': [], 'osmTrees': []}
    towers = {}
    for e in osm['elements']:
        t = e.get('tags', {})
        if e['type'] == 'node':
            pt = local(e['lat'], e['lon'])
            if t.get('power') in ('tower', 'portal', 'pole'):
                towers[e['id']] = pt
                out['powerTowers'].append([round(pt[0], 2), round(pt[1], 2)])
            elif t.get('highway') == 'street_lamp':
                out['poles'].append({'at': [round(pt[0], 2), round(pt[1], 2)], 'kind': 'lamp', 'height': 9.0})
            elif t.get('man_made') == 'flagpole':
                out['poles'].append({'at': [round(pt[0], 2), round(pt[1], 2)], 'kind': 'flag', 'height': 10.0})
            elif t.get('man_made') == 'petroleum_well':
                out['poles'].append({'at': [round(pt[0], 2), round(pt[1], 2)], 'kind': 'pumpjack', 'height': 4.0})
            elif t.get('natural') == 'tree':
                out['osmTrees'].append(pt)
            continue
        if e['type'] != 'way' or 'geometry' not in e:
            continue
        ring = ring_local(e['geometry'])
        closed = len(ring) > 3 and math.dist(ring[0], ring[-1]) < 0.5
        if closed:
            ring = ring[:-1]
        mm = t.get('man_made')
        if mm in ('storage_tank', 'water_tower') and closed:
            c = centroid(ring)
            r = math.sqrt(area(ring) / math.pi)
            out['tanks'].append({'at': [round(c[0], 2), round(c[1], 2)], 'r': round(r, 2), 'kind': mm,
                                 'height': 40.0 if mm == 'water_tower' else round(min(12.0, max(5.0, 0.8 * 2 * r)), 1)})
        elif 'building' in t and closed:
            a = area(ring)
            if a < 8:
                continue
            out['buildings'].append({'poly': [[round(p[0], 2), round(p[1], 2)] for p in ring], 'height': round(building_height(t, a), 1),
                                     'name': t.get('name'), 'kind': t.get('building')})
        elif t.get('natural') == 'water' and closed:
            out['water'].append([[round(p[0], 2), round(p[1], 2)] for p in ring])
        elif t.get('power') == 'line':
            out['powerLines'].append({'points': [[round(p[0], 2), round(p[1], 2)] for p in ring], 'voltage': t.get('voltage')})
    return out


def main():
    os.makedirs(OUT_IMG, exist_ok=True)
    os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True)
    width, depth = box_size(SOUTH, WEST, NORTH, EAST)
    print(f'site {width:.0f} m E-W x {depth:.0f} m N-S')

    # --- Imagery -------------------------------------------------------
    far = naip('far.jpg', SOUTH, WEST, NORTH, EAST, (2048, round(2048 * depth / width)))
    far.save(os.path.join(OUT_IMG, 'far.jpg'), quality=86)
    for name, half, px in LAYERS:
        dlat, dlon = half / M_LAT, half / M_LON
        img = naip(f'{name}.jpg', LAUNCH[0] - dlat, LAUNCH[1] - dlon, LAUNCH[0] + dlat, LAUNCH[1] + dlon, (px, px))
        img.save(os.path.join(OUT_IMG, f'{name}.jpg'), quality=86)
    # Near-infrared false colour (NIR, R, G) at ~1 m for the tree finder.
    nir = naip('nir.jpg', SOUTH, WEST, NORTH, EAST, (round(width), round(depth)), bands='3,0,1')
    print('imagery saved')

    # --- OSM features --------------------------------------------------
    osm = overpass()
    site = process_osm(osm)
    print(f"osm: {len(site['buildings'])} buildings, {len(site['tanks'])} tanks, {len(site['powerLines'])} power lines, "
          f"{len(site['powerTowers'])} towers, {len(site['poles'])} poles, {len(site['water'])} ponds")

    # Roof colours from the imagery (median of samples inside the footprint).
    farpx = np.asarray(far).astype(np.float32)
    fh, fw = farpx.shape[:2]
    sw0 = local(SOUTH, WEST)
    ne0 = local(NORTH, EAST)
    for b in site['buildings']:
        poly = b['poly']
        ns = [p[0] for p in poly]
        ws = [p[1] for p in poly]
        samples = []
        for fn in np.linspace(min(ns), max(ns), 9):
            for fwst in np.linspace(min(ws), max(ws), 9):
                if inside_poly((fn, fwst), poly):
                    px = int((sw0[1] - fwst) / (sw0[1] - ne0[1]) * (fw - 1))
                    py = int((ne0[0] - fn) / (ne0[0] - sw0[0]) * (fh - 1))
                    if 0 <= px < fw and 0 <= py < fh:
                        samples.append(farpx[py, px])
        if samples:
            b['roof'] = '#%02x%02x%02x' % tuple(int(c) for c in np.median(np.array(samples), 0))

    # --- Trees from the near-infrared image ------------------------------
    mask, cdepth = canopy_mask(nir)
    polys = [b['poly'] for b in site['buildings']] + site['water']

    def exclude(n, w):
        if math.hypot(n, w) < 18:  # keep the launch area clear
            return True
        return any(inside_poly((n, w), p) for p in polys if abs(p[0][0] - n) < 400 and abs(p[0][1] - w) < 400)

    rng = np.random.default_rng(7)
    trees = place_trees(mask, cdepth, exclude, rng)
    for n, w in site.pop('osmTrees'):
        trees.append((n, w, 7.0, 2.5))
    print(f'trees: {len(trees)} (canopy {mask.mean() * 100:.1f} % of the site)')
    packed = np.array([[round(n * 10), round(w * 10), round(h * 10), round(r * 10)] for n, w, h, r in trees], dtype='<i2')
    site['trees'] = {'count': len(trees), 'scale': 0.1, 'int16x4': base64.b64encode(packed.tobytes()).decode()}

    # --- Ground layers and metadata --------------------------------------
    sw = local(SOUTH, WEST)
    ne = local(NORTH, EAST)
    layers = [{'url': 'maps/airfield/far.jpg', 'center': [round((sw[0] + ne[0]) / 2, 2), round((sw[1] + ne[1]) / 2, 2)], 'size': [round(width, 2), round(depth, 2)]}]
    for name, half, _ in LAYERS:
        layers.append({'url': f'maps/airfield/{name}.jpg', 'center': [0, 0], 'size': [2 * half, 2 * half]})
    edge = np.asarray(far.resize((64, 64))).reshape(-1, 3)
    site.update({
        'origin': {'lat': LAUNCH[0], 'lon': LAUNCH[1]},
        # Distances from the launch point to the edges of the imagery [m].
        'bounds': {'north': round(ne[0], 1), 'south': round(-sw[0], 1), 'east': round(-ne[1], 1), 'west': round(sw[1], 1)},
        'imagery': layers,
        'groundColor': '#%02x%02x%02x' % tuple(int(c) for c in edge.mean(0)),
        'attribution': 'Imagery: USDA NAIP via USGS The National Map (public domain). Map data © OpenStreetMap contributors (ODbL).',
        'imageryDate': 'NAIP mosaic as served January 2025',
    })
    with open(OUT_JSON, 'w') as f:
        json.dump(site, f, separators=(',', ':'))
    print(f'wrote {OUT_JSON} ({os.path.getsize(OUT_JSON) / 1024:.0f} KB)')


if __name__ == '__main__':
    main()
