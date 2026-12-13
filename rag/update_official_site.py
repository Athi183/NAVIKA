"""Check or record the official MITS sitemap fingerprint for scheduled refreshes."""

import argparse
import hashlib
import json
import os
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlparse

BASE_URL = "https://mgmits.ac.in/"
STATE_FILE = Path(__file__).resolve().parent / "data" / "official_site_sitemap_state.json"
HEADERS = {"User-Agent": "NAVIKA official site refresh checker/1.0"}


def fetch(url):
    request = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(request, timeout=25) as response:
        return response.read()


def sitemap_fingerprint():
    robots_url = BASE_URL.rstrip("/") + "/robots.txt"
    candidates = [BASE_URL.rstrip("/") + suffix for suffix in ("/sitemap.xml", "/sitemap_index.xml", "/wp-sitemap.xml")]
    try:
        robots = fetch(robots_url).decode("utf-8", errors="replace")
        candidates.extend(line.split(":", 1)[1].strip() for line in robots.splitlines() if line.lower().startswith("sitemap:"))
    except Exception:
        pass

    queue = list(dict.fromkeys(candidates))
    visited = set()
    entries = set()
    while queue and len(visited) < 100:
        sitemap = queue.pop(0)
        if sitemap in visited:
            continue
        visited.add(sitemap)
        try:
            root = ET.fromstring(fetch(sitemap))
        except Exception:
            # Some common sitemap names may not exist; keep checking the other
            # candidates and any sitemap URL declared by robots.txt.
            continue
        for node in root.iter():
            tag = node.tag.rsplit("}", 1)[-1].lower()
            if tag not in {"url", "sitemap"}:
                continue
            loc = next((child.text.strip() for child in node if child.tag.rsplit("}", 1)[-1].lower() == "loc" and child.text), None)
            if not loc:
                continue
            lastmod = next((child.text.strip() for child in node if child.tag.rsplit("}", 1)[-1].lower() == "lastmod" and child.text), "")
            if tag == "sitemap":
                if urlparse(loc).netloc == urlparse(BASE_URL).netloc:
                    queue.append(loc)
            else:
                entries.add(f"{loc}\t{lastmod}")

    if not entries:
        raise RuntimeError("MITS sitemap check produced no page entries; refusing to advance refresh state.")
    payload = "\n".join(sorted(entries))
    fingerprint = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return fingerprint, len(entries)


def write_state(fingerprint, page_count):
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    data = {"site": BASE_URL, "fingerprint": fingerprint, "sitemap_pages": page_count}
    fd, temporary = tempfile.mkstemp(prefix=".sitemap-state-", dir=STATE_FILE.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(data, stream, indent=2)
            stream.write("\n")
        os.replace(temporary, STATE_FILE)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--check", action="store_true")
    group.add_argument("--record", action="store_true")
    parser.add_argument("--fingerprint", help="Fingerprint captured before a crawl")
    parser.add_argument("--page-count", type=int, default=0)
    args = parser.parse_args()

    if args.record:
        if not args.fingerprint:
            parser.error("--record requires --fingerprint")
        write_state(args.fingerprint, args.page_count)
        return

    fingerprint, count = sitemap_fingerprint()
    previous = {}
    if STATE_FILE.is_file():
        previous = json.loads(STATE_FILE.read_text(encoding="utf-8"))
    changed = fingerprint != previous.get("fingerprint")
    print(f"changed={'true' if changed else 'false'}")
    print(f"fingerprint={fingerprint}")
    print(f"page_count={count}")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as stream:
            stream.write(f"changed={'true' if changed else 'false'}\n")
            stream.write(f"fingerprint={fingerprint}\n")
            stream.write(f"page_count={count}\n")


if __name__ == "__main__":
    main()
