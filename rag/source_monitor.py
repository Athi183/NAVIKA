"""Conditional source checks using ETag/Last-Modified when supported."""
from __future__ import annotations

import requests


def check_source(url: str, *, etag: str | None = None, last_modified: str | None = None, timeout: float = 20) -> dict:
    """Check one URL without confusing transient errors with deletion.

    A 410 is treated as confirmed removal. A 404, timeout, unsupported HEAD,
    or other error is inconclusive and the crawler gets a chance to fetch it.
    """
    headers = {}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    try:
        response = requests.head(url, headers=headers, timeout=timeout, allow_redirects=True)
    except requests.RequestException as error:
        return {"status": "inconclusive", "error": str(error), "etag": etag, "last_modified": last_modified}

    current_etag = response.headers.get("ETag")
    current_modified = response.headers.get("Last-Modified")
    if response.status_code == 304:
        return {"status": "unchanged", "etag": current_etag or etag, "last_modified": current_modified or last_modified}
    if response.status_code == 410:
        return {"status": "confirmed_deleted", "etag": current_etag, "last_modified": current_modified}
    if response.status_code in {405, 501}:
        return {"status": "unsupported", "etag": current_etag, "last_modified": current_modified}
    if response.status_code >= 400:
        return {"status": "inconclusive", "error": f"HTTP {response.status_code}", "etag": current_etag, "last_modified": current_modified}

    if etag:
        unchanged = bool(current_etag and current_etag == etag)
    elif last_modified:
        unchanged = bool(current_modified and current_modified == last_modified)
    else:
        unchanged = False
    return {
        "status": "unchanged" if unchanged else "modified",
        "etag": current_etag,
        "last_modified": current_modified,
        "final_url": response.url,
    }
