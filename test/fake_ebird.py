"""Tiny stand-in for ebird.org to test the bookmarklet locally.

Usage: python3 test/fake_ebird.py [port] [csv]   (defaults: 8001, test/sample-lifelist.csv)

  /           harness page with the bookmarklet built for this origin
  /login      sets a session cookie (like being logged in to eBird)
  /logout     clears it
  /lifelist   the CSV with a session, otherwise 302 to a fake login page,
              mimicking https://ebird.org/lifelist?...&fmt=csv
"""
import http.server
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8001
CSV = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "sample-lifelist.csv")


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
        else:
            self._send(404, b"not found")


if __name__ == "__main__":
    print(f"fake eBird on http://localhost:{PORT} serving {CSV}")
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
