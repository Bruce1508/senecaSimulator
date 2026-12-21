import json
import os
import sys

template, preview_json, audit_json, extra_json, three_js, orbit_js, out = sys.argv[1:8]
esc = lambda text: text.replace("</", "<\\/")
html = open(template).read()
parts = {
    "/*PREVIEW_JSON*/": open(preview_json).read(),
    "/*EXTRA_JSON*/": open(extra_json).read(),
    "/*AUDIT_JSON*/": json.dumps(json.load(open(audit_json))["summary"], separators=(",", ":")),
    "/*THREE_SRC*/": open(three_js).read().replace("'./three.core.js'", "'three/core'"),
    "/*CORE_SRC*/": open(os.path.join(os.path.dirname(three_js), "three.core.js")).read(),
    "/*ORBIT_SRC*/": open(orbit_js).read(),
}
for marker, text in parts.items():
    assert html.count(marker) == 1, marker
    html = html.replace(marker, esc(text))
assert "cdn.jsdelivr" not in html and "./three.core.js" not in html
open(out, "w").write(html)
print("bytes", len(html.encode()))
