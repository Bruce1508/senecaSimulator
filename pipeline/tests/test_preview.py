import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOSTILE = "</script><img src=x onerror=alert(1)><!--<script>"


def test_template_never_parses_data_as_html():
    src = open(os.path.join(HERE, "preview_template.html")).read()
    sinks = re.findall(r"innerHTML|outerHTML|insertAdjacentHTML|document\.write", src)
    assert not sinks, f"{sinks}: OSM names and labels are untrusted; build DOM nodes and set textContent instead"


def test_embedded_json_cannot_break_out_of_its_script_tag(tmp_path):
    def put(name, text):
        (tmp_path / name).write_text(text)
        return str(tmp_path / name)

    data = {"osm_buildings": [{"name": HOSTILE}]}
    put("three.core.js", "export const core = 1;")
    args = [
        os.path.join(HERE, "preview_template.html"),
        put("preview.json", json.dumps(data)),
        put("audit.json", json.dumps({"summary": {"lidar": {"date": HOSTILE}}})),
        put("extra.json", json.dumps({"labels": [{"text": HOSTILE}]})),
        put("three.module.js", "import './three.core.js';"),
        put("orbit.js", "export const orbit = 1;"),
        str(tmp_path / "out.html"),
    ]
    subprocess.run([sys.executable, "-I", os.path.join(HERE, "build_preview.py"), *args], check=True, capture_output=True)
    html = (tmp_path / "out.html").read_text()
    for sid in ("data", "audit", "extra"):
        body = html.split(f'id="{sid}">', 1)[1].split("</script>", 1)[0]
        assert "<" not in body, f"raw '<' in the {sid} JSON lets a name close or comment out its <script>"
    assert json.loads(html.split('id="data">', 1)[1].split("</script>", 1)[0]) == data, "escaping must not change the data"
