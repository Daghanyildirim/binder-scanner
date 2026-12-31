"""Put today's TCGplayer market prices into web/cards.json and web/sealed.json. Needs only Python itself.

Prices come from tcgcsv.com, a daily copy of TCGplayer's price list. The cards and their order stay as they are,
because the scanner's picture fingerprints depend on that order. The sealed list is made fresh, so new products appear.
"""
import json, re, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

WEB = Path(__file__).resolve().parent / "web"
CARDS, SEALED = WEB / "cards.json", WEB / "sealed.json"
BASE = "https://tcgcsv.com/tcgplayer"
CATEGORIES = (3, 85, 68)             # English Pokemon, Japanese Pokemon, One Piece


def get(path, tries=4):
    for i in range(tries):
        try:
            req = urllib.request.Request(f"{BASE}/{path}", headers={"User-Agent": "binder-scanner/1.0"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.loads(r.read())["results"]
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))


def barcode(text):
    """13 digits, or None when it is not a real UPC/EAN number (the list has case codes and typos in it)."""
    d = re.sub(r"\D", "", text)
    if len(d) not in (12, 13):
        return None
    d = d.zfill(13)
    check = -sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(d[:12])) % 10
    return d if check == int(d[12]) else None


def read_set(job):
    category, group = job
    prices = {}
    for p in get(f"{category}/{group['groupId']}/prices"):
        v = [p["marketPrice"], p["lowPrice"], p["midPrice"]]
        if any(v):
            prices.setdefault(p["productId"], {})[p["subTypeName"]] = v
    sealed = []
    for p in get(f"{category}/{group['groupId']}/products"):
        ext = {e["name"]: e["value"] for e in p.get("extendedData", [])}
        if not ext.keys() & {"Number", "Rarity", "HP", "CardType"}:      # those are single cards
            sealed.append([p["productId"], p["name"], prices.get(p["productId"], {}), barcode(ext.get("UPC", ""))])
    return prices, sealed


def main():
    data = json.loads(CARDS.read_text(encoding="utf-8"))
    jobs = [(c, g) for c in CATEGORIES for g in get(f"{c}/groups")]
    prices, sets, jp, op, items = {}, [], [], [], []
    with ThreadPoolExecutor(4) as ex:
        for (category, group), (p, sealed) in zip(jobs, ex.map(read_set, jobs)):
            prices.update(p)
            if sealed:
                items += [[i, name, len(sets), pr, code] for i, name, pr, code in sealed]
                sets.append(group["name"])
                jp.append(int(category == 85))
                op.append(int(category == 68))

    before = sum(1 for c in data["cards"] if c[5])
    for c in data["cards"]:
        c[5] = prices.get(c[0], {})
    after = sum(1 for c in data["cards"] if c[5])
    print(f"{len(jobs)} sets, {after} of {len(data['cards'])} cards have a price (was {before})")
    old = sum(1 for x in json.loads(SEALED.read_text(encoding="utf-8"))["items"] if x[3]) if SEALED.exists() else 0
    now = sum(1 for x in items if x[3])
    print(f"{len(items)} sealed products, {now} have a price (was {old}), {sum(1 for x in items if x[4])} have a barcode")
    if after < before * 0.9 or now < old * 0.9:
        sys.exit("Too many prices are missing, so the old ones stay.")

    data["date"] = date.today().isoformat()
    items.sort(key=lambda x: -x[0])          # newest first
    SEALED.write_text(json.dumps({"date": data["date"], "sets": sets, "jp": jp, "op": op, "items": items}, separators=(",", ":")), encoding="utf-8")
    CARDS.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")


main()
