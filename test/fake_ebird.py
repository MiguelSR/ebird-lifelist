"""Tiny stand-in for ebird.org to test the bookmarklet locally.

Usage: python3 test/fake_ebird.py [port] [csv]   (defaults: 8001, test/sample-lifelist.csv)

  /           harness page with the bookmarklet built for this origin
  /login      sets a session cookie (like being logged in to eBird)
  /logout     clears it
  /lifelist   the CSV with a session, otherwise 302 to a fake login page,
              mimicking https://ebird.org/lifelist?...&fmt=csv
  /targets    a synthetic "Target species" page (made-up frequencies, same
              markup as ebird.org/targets); bmo=1&emo=12 gives the whole year
"""
import http.server
import os
import sys
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8001
CSV = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "sample-lifelist.csv")


# (code, English name, frequency now %, frequency whole year %) — made up.
TARGETS = [
    ("sposta1", "Spotless Starling", 51.9, 48.6),
    ("eurmag1", "Eurasian Magpie", 41.0, 37.3),
    ("redkit1", "Red Kite", 12.5, 4.1),
    ("comcra", "Common Crane", 6.2, 1.4),
    ("boneag2", "Bonelli's Eagle", 3.3, 3.5),
    ("whtdip1", "White-throated Dipper", 1.2, 1.3),
]
EXOTIC = [("monpar", "Monk Parakeet", 9.9, 9.0)]


def targets_page(query):
    q = parse_qs(query)
    whole_year = q.get("bmo") == ["1"] and q.get("emo") == ["12"]
    region = q.get("r1", ["?"])[0]

    def items(rows):
        out = []
        for i, (code, name, now, year) in enumerate(rows, 1):
            f = year if whole_year else now
            out.append(f"""<li class="ResultsStats ResultsStats--action ResultsStats--toEdge">
  <div class="ResultsStats-index"><span>{i}.</span></div>
  <div class="ResultsStats-title"><div class="SpecimenHeader"><h5 class="SpecimenHeader-joined u-inline-xs">
    <a href="/species/{code}/{region}" data-species-code="{code}"> {name} </a></h5></div></div>
  <div class="ResultsStats-stats" title="{str(f).replace('.', ',')}% frequency">
    <span class="Heading Heading--h4">{str(f).replace('.', ',')}%</span> <span>frecuencia</span></div>
</li>""")
        return "\n".join(out)

    def section(hid, title, rows):
        return f"""<section><div class="ResultsStats ResultsStats--binHeading">
  <h3 id="{hid}" class="Heading Heading--h5">{title}</h3></div>
  <ol class="UnorderedList">{items(rows)}</ol></section>"""

    return f"""<!doctype html><html lang="es"><body>
<div id="targets-results">
  <p>Basado en {'25.764' if whole_year else '3.789'} listas completas</p>
  <h2>{len(TARGETS)} especies observadas en Granada, Andalucía, ES entre Dic y Ene que necesitas para tu Listado Mundo Vitalicio</h2>
  {section("native-and-naturalized", "Nativa, naturalizada o provisional", TARGETS)}
  {section("exotic-escapee", "Exótica: Escapada", EXOTIC)}
</div></body></html>""".encode()


class Handler(http.server.BaseHTTPRequestHandler):
    def _send(self, code, body=b"", ctype="text/html; charset=utf-8", headers=()):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        logged_in = "session=1" in (self.headers.get("Cookie") or "")
        if path == "/":
            with open(os.path.join(HERE, "fake-ebird.html"), "rb") as f:
                self._send(200, f.read())
        elif path == "/login":
            self._send(302, headers=[("Set-Cookie", "session=1; Path=/"), ("Location", "/")])
        elif path == "/logout":
            self._send(302, headers=[("Set-Cookie", "session=; Path=/; Max-Age=0"), ("Location", "/")])
        elif path == "/lifelist":
            if not logged_in:
                self._send(302, headers=[("Location", "https://secure.birds.cornell.edu/cassso/login")])
                return
            with open(CSV, "rb") as f:
                self._send(200, f.read(), "text/csv; charset=utf-8",
                           [("Content-Disposition", 'attachment; filename="ebird_world_life_list.csv"')])
        elif path == "/targets":
            if not logged_in:
                self._send(302, headers=[("Location", "https://secure.birds.cornell.edu/cassso/login")])
                return
            self._send(200, targets_page(urlparse(self.path).query))
        else:
            self._send(404, b"not found")


if __name__ == "__main__":
    print(f"fake eBird on http://localhost:{PORT} serving {CSV}")
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
