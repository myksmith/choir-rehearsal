#!/usr/bin/env python3
"""Write songs.json - the playlist - from the files in music/.

  python3 songlist.py

The app reads songs.json, so it runs as plain static files (Cloudflare Pages, any web server,
`python3 -m http.server`). Cloudflare Pages runs this as its build command on every deploy,
so adding a song is just: put the file in music/, commit, push.
Order and display titles come from music/order.txt ("file name | optional title" per line).
Songs not listed there follow, sorted by filename, numbers in natural order ("No2" before "No10").
server.js applies the same rules when it serves the app itself.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
EXT = re.compile(r"\.(mxl|musicxml|xml)$", re.I)


def natural(name):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name)]


def read_order():
    """music/order.txt -> {file name: (position, title or None)}"""
    path = ROOT / "music" / "order.txt"
    order = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            name, _, title = (x.strip() for x in line.partition("|"))
            order.setdefault(name, (len(order), title or None))
    return order


order = read_order()
files = [f.name for f in (ROOT / "music").iterdir()
         if f.is_file() and EXT.search(f.name) and not f.name.startswith(".")]
files.sort(key=lambda n: (0, order[n][0]) if n in order else (1, natural(n)))
songs = [{"file": n, "title": (order.get(n, (0, None))[1] or EXT.sub("", n))} for n in files]
for missing in sorted(set(order) - set(files)):
    print(f"order.txt: no such file in music/: {missing}")
(ROOT / "songs.json").write_text(json.dumps(songs, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"songs.json: {len(songs)} songs")
