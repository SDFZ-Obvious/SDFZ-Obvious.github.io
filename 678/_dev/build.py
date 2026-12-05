# -*- coding: utf-8 -*-
import json, os, sys, io
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", ".."))
from nhce_words import UNITS

rows = []
for ui, (title, lst) in enumerate(UNITS):
    u = ui + 6
    for k, (w, ipa, pos, cn) in enumerate(lst, 1):
        rows.append({
            "id": "%d-%03d" % (u, k),
            "u": u,
            "w": w,
            "i": ipa,
            "p": pos,
            "cn": cn,
            "ph": 1 if pos == "短语" else 0,
        })

tpl = io.open(os.path.join(HERE, "template.html"), encoding="utf-8").read()
payload = json.dumps(rows, ensure_ascii=False, separators=(",", ":"))
html = tpl.replace("__WORDS__", payload)
io.open(os.path.join(HERE, "..", "index.html"), "w", encoding="utf-8").write(html)

print("entries:", len(rows))
for u in (6, 7, 8):
    sub = [r for r in rows if r["u"] == u]
    print("  U%d: %d (phrases %d)" % (u, len(sub), sum(r["ph"] for r in sub)))
print("size:", round(len(html.encode("utf-8")) / 1024, 1), "KB")

