"""產生 static/aurora-map.json（極光頁底圖＋AACGM 磁緯網格）。

只在需要更新底圖或磁場年份時手動執行，不屬於每 30 分鐘的資料更新。
需要 aacgmv2（不在 astro venv 內）：
  uv venv -p 3.12 <tmp> && uv pip install --python <tmp> aacgmv2
底圖來源：Natural Earth（公有領域）。
"""
import datetime as dt
import json
import math
import urllib.request
from pathlib import Path

import aacgmv2

OUT = Path(__file__).resolve().parent.parent / "static" / "aurora-map.json"
BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
EPOCH = dt.datetime(2027, 1, 1)
HEIGHT_KM = 110
GRID = {"lon0": -180, "dlon": 3, "nlon": 120, "lat0": 24, "dlat": 2, "nlat": 33}


def fetch(name):
    with urllib.request.urlopen(BASE + name + ".geojson", timeout=60) as response:
        return json.load(response)["features"]


def simplify(ring, tolerance):
    out = []
    for lon, lat in ring:
        if not out or abs(lon - out[-1][0]) + abs(lat - out[-1][1]) >= tolerance:
            out.append([round(lon, 1), round(lat, 1)])
    return out


def lines(features, tolerance, minimum, keep=lambda props: True):
    out = []
    for feature in features:
        geometry = feature["geometry"]
        if not geometry or not keep(feature["properties"]):
            continue
        kind, coords = geometry["type"], geometry["coordinates"]
        if kind in ("Polygon", "MultiLineString"):
            parts = coords
        elif kind == "MultiPolygon":
            parts = [ring for polygon in coords for ring in polygon]
        else:
            parts = [coords]
        for part in parts:
            if max(p[0] for p in part) >= 30 or not any(p[0] < -12 and p[1] > 14 for p in part):
                continue
            slim = simplify(part, tolerance)
            if len(slim) >= minimum:
                out.append(slim)
    return out


def magnetic_grid():
    values = []
    for j in range(GRID["nlat"]):
        for i in range(GRID["nlon"]):
            lat = GRID["lat0"] + j * GRID["dlat"]
            lon = GRID["lon0"] + i * GRID["dlon"]
            mlat = aacgmv2.convert_latlon(lat, lon, HEIGHT_KM, EPOCH, method_code="G2A")[0]
            values.append(None if math.isnan(mlat) else round(mlat, 2))
    return values


def main():
    north_america = lambda p: (p.get("adm0_a3") or p.get("ADM0_A3")) in ("USA", "CAN")
    payload = {
        "source": "Natural Earth (public domain); AACGM-v2 %d km, %s" % (HEIGHT_KM, EPOCH.date()),
        "land": lines(fetch("ne_50m_land"), 0.3, 4),
        "lakes": lines(fetch("ne_50m_lakes"), 0.3, 4),
        "states": lines(fetch("ne_50m_admin_1_states_provinces_lines"), 0.3, 2, north_america),
        "borders": lines(fetch("ne_50m_admin_0_boundary_lines_land"), 0.3, 2),
        "mlat": {**GRID, "v": magnetic_grid()},
    }
    OUT.write_bytes(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    print(OUT, OUT.stat().st_size, {k: len(v) for k, v in payload.items() if isinstance(v, list)},
          "missing mlat", payload["mlat"]["v"].count(None))


if __name__ == "__main__":
    main()
