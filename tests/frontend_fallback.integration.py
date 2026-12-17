"""Verify frontend navigation and static responses on an isolated SmartCourse API."""

import re
import sys
import urllib.error
import urllib.parse
import urllib.request


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python frontend_fallback.integration.py http://127.0.0.1:PORT")
    base = sys.argv[1].rstrip("/")
    parsed = urllib.parse.urlsplit(base)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("An isolated loopback API is required")
    checks = 0

    def check(condition, label):
        nonlocal checks
        if not condition:
            raise AssertionError(label)
        checks += 1
        print("PASS", label, flush=True)

    def fetch(path, expected=200, **headers):
        request = urllib.request.Request(base + path, headers=headers)
        try:
            response = urllib.request.urlopen(request, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            check(response.status == expected, f"GET {path} returns {expected} (got {response.status})")
            return response.headers, response.read()

    document_headers = {"Accept": "text/html", "Sec-Fetch-Dest": "document"}
    conditional_headers = {**document_headers, "If-Modified-Since": "Wed, 31 Dec 2098 23:59:59 GMT",
                           "If-None-Match": "*"}
    _, index = fetch("/", **document_headers)
    check(b"<html" in index.lower(), "root returns HTML")
    for path in ("/login", "/index.html", "/classes/example/lessons?tab=overview"):
        headers, body = fetch(path, **conditional_headers)
        check("no-store" in headers.get("Cache-Control", ""), f"{path} prevents entry caching")
        check(body == index, f"{path} returns the current entry document")

    script = re.search(rb'<script[^>]+src="(/assets/[^\"]+\.js)"', index)
    check(script is not None, "entry document references a JavaScript asset")
    script_path = script.group(1).decode("ascii")
    headers, script_body = fetch(script_path, **{"Sec-Fetch-Dest": "script"})
    check(headers.get_content_type() in ("application/javascript", "text/javascript"),
          "JavaScript asset has a JavaScript MIME type")
    check(bool(script_body) and b"<html" not in script_body[:100].lower(), "JavaScript asset returns JavaScript")
    headers, body = fetch("/browser-capability.js", **conditional_headers)
    check("no-store" in headers.get("Cache-Control", "") and b"<html" not in body[:100].lower(),
          "browser capability script is current and contains JavaScript")

    for path in ("/assets/missing.js", "/assets/missing.wasm", "/missing.js", "/@vite/client",
                 "/src/main.ts", "/assets/missing", "/api/missing"):
        _, body = fetch(path, 404, **document_headers)
        check(b"<html" not in body[:200].lower(), f"{path} does not return HTML")
    _, body = fetch("/missing-script", 404, **{"Sec-Fetch-Dest": "script"})
    check(b"<html" not in body[:200].lower(), "script requests do not use the navigation fallback")
    _, body = fetch("/api/v1/missing", 401)
    check(b"<html" not in body[:200].lower(), "API requests do not use the navigation fallback")
    print(f"PASS {checks} frontend fallback checks", flush=True)


if __name__ == "__main__":
    main()
