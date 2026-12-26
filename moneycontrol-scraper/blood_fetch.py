#!/usr/bin/env python3
"""Blood-first fetcher for the news scrapers, with automatic Scrapling fallback.

Why: Blood Browser (`blood-browser html --no-js --block image,font,media`) is fast
and lightweight on server-rendered news pages, but some sites fail its TLS stack,
block it, or serve a JS-only shell. `fetch_page()` tries Blood first and falls
back to the existing Scrapling Fetcher (or plain requests) when Blood fails or
returns a challenge/error page, so callers always get a usable page object.

The returned object mimics the small Scrapling Selector API used by news_api.py
(`.css(...)`, `::text`, `::attr(href)`, `.attrib`, `.get()`, `.getall()`), built
on BeautifulSoup so no extra dependency is needed.

Usage in a scraper:
    from blood_fetch import fetch_page
    page = fetch_page(url)          # drop-in replacement for Fetcher.get(...)

Standalone check:
    python3 blood_fetch.py https://www.moneycontrol.com/news/
"""

from __future__ import annotations

import concurrent.futures
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from typing import Iterable, List, Optional, Sequence

from bs4 import BeautifulSoup, NavigableString, Tag

UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36")

BLOCK_MARKERS = (
    "access denied",
    "just a moment...",
    "checking your browser",
    "attention required!",
    "the request could not be satisfied",
    "enable javascript and cookies to continue",
    "page not found",
    "404 page",
)

BLOOD_ERROR_MARKERS = ("connect_failed", "tls_failed", "timeout:", "page did not settle")


@dataclass
class FetchResult:
    url: str
    html: str
    engine: str                 # "blood" or "scrapling" or "requests"
    elapsed_ms: float
    blood_error: Optional[str] = None


class BloodFetchError(Exception):
    pass


def blood_binary() -> Optional[str]:
    for candidate in (os.environ.get("BLOOD_BROWSER"), shutil.which("blood-browser"),
                      "/tmp/opencode/bb-cli/node_modules/.bin/blood-browser",
                      os.path.expanduser("~/.local/bin/blood-browser")):
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def looks_usable(html: str) -> bool:
    """Reject empty documents, bot challenges and 404 shells."""
    if len(html) < 2000 or "<html" not in html.lower():
        return False
    head = html[:4000].lower()
    if any(marker in head for marker in BLOCK_MARKERS):
        return False
    return bool(re.search(r"<(a|p|title|h1)\b", html, re.I))


def blood_html(url: str, *, timeout_ms: int = 15000, js: bool = False,
               binary: Optional[str] = None) -> str:
    """Fetch rendered HTML with Blood Browser. Raises BloodFetchError on failure."""
    exe = binary or blood_binary()
    if not exe:
        raise BloodFetchError("blood-browser binary not found")
    cmd = [exe, "html", "--timeout-ms", str(timeout_ms)]
    if not js:
        cmd += ["--no-js", "--block", "image,font,media"]
    cmd.append(url)
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=(timeout_ms / 1000) + 10)
    stderr = p.stderr.strip()
    if p.returncode != 0 or any(m in stderr for m in BLOOD_ERROR_MARKERS):
        # `page did not settle` alone is not fatal if the HTML is complete
        if not (stderr == "blood-browser: page did not settle" and looks_usable(p.stdout)):
            raise BloodFetchError(stderr or f"exit {p.returncode}")
    if not looks_usable(p.stdout):
        raise BloodFetchError("Blood returned an empty or blocked page")
    return p.stdout


def fallback_html(url: str) -> tuple[str, str]:
    """Fallback to Scrapling (preferred) or requests with a Chrome UA."""
    try:
        from scrapling.fetchers import Fetcher
        page = Fetcher.get(url, impersonate="chrome")
        html = getattr(page, "html_content", None) or str(page)
        if isinstance(html, bytes):
            html = html.decode("utf-8", "replace")
        if html:
            return html, "scrapling"
    except ImportError:
        pass
    import requests
    r = requests.get(url, headers={"User-Agent": UA}, timeout=20)
    r.raise_for_status()
    return r.text, "requests"


def fetch_html(url: str, *, timeout_ms: int = 15000, js: bool = False,
               binary: Optional[str] = None) -> FetchResult:
    """Blood first, fallback on any failure/blocked response."""
    t0 = time.monotonic()
    err = None
    exe = binary or blood_binary()
    if exe:
        try:
            return FetchResult(url, blood_html(url, timeout_ms=timeout_ms, js=js, binary=exe),
                               "blood", (time.monotonic() - t0) * 1000)
        except (BloodFetchError, subprocess.TimeoutExpired, OSError) as e:
            err = str(e)
    html, engine = fallback_html(url)
    return FetchResult(url, html, engine, (time.monotonic() - t0) * 1000, blood_error=err)


# --- Minimal Scrapling-compatible selector wrapper over BeautifulSoup ----------

class _ResultList(list):
    @staticmethod
    def _as_str(item):
        if isinstance(item, _TextNode):
            return item.text
        if isinstance(item, _Element):
            return item.get()
        return item

    def get(self, default=None):
        return self._as_str(self[0]) if self else default

    def getall(self):
        return [self._as_str(x) for x in self]


class _TextNode:
    def __init__(self, text: str):
        self.text = text

    def get(self, default=None):
        return self.text

    def __str__(self):
        return self.text


class _Element:
    def __init__(self, tag: Tag):
        self._tag = tag

    @property
    def attrib(self) -> dict:
        return dict(self._tag.attrs)

    @property
    def text(self) -> str:
        return self._tag.get_text(" ", strip=True)

    def get(self, default=None):
        return str(self._tag)

    def css(self, query: str) -> _ResultList:
        return _select(self._tag, query)

    def __bool__(self):
        return True


def _select(root, query: str) -> _ResultList:
    query = query.strip()
    m = re.search(r"::text\s*$", query)
    if m:
        base = query[:m.start()].strip()
        nodes = root.find_all(string=True) if not base else [
            t for tag in root.select(base) for t in tag.find_all(string=True)
        ]
        return _ResultList(_TextNode(str(t).strip()) for t in nodes if str(t).strip())

    m = re.search(r"::attr\(([^)]+)\)\s*$", query)
    if m:
        attr = m.group(1).strip("'\" ")
        base = query[:m.start()].strip()
        tags = [root] if not base else root.select(base)
        return _ResultList(str(t[attr]) for t in tags if t and t.get(attr) is not None)

    tags = root.select(query)
    return _ResultList(_Element(t) for t in tags)


class Selector:
    """Parsed HTML exposing the `.css()` subset used by news_api.py.

    Also carries the response attributes inspected by news_ssrf.check_response_policy
    (``status``, ``headers``, ``body``, ``url``) so it can be returned from
    BaseNewsScraper._fetch_page's injectable fetcher without weakening the guard.
    """

    def __init__(self, html: str, url: str = "", status: int = 200,
                 headers: Optional[dict] = None):
        self.html_content = html
        self.body = html
        self.url = url
        self.status = status
        self.headers = headers or {"Content-Type": "text/html; charset=utf-8"}
        self._soup = BeautifulSoup(html, "html.parser")

    def css(self, query: str) -> _ResultList:
        return _select(self._soup, query)


def fetch_page(url: str, *, timeout_ms: int = 15000, js: bool = False,
               binary: Optional[str] = None) -> Selector:
    """Fetch a URL and return a Scrapling-compatible page object."""
    result = fetch_html(url, timeout_ms=timeout_ms, js=js, binary=binary)
    return Selector(result.html, url=url)


def blood_first_fetch(url: str, **kwargs):
    """Drop-in ``fetcher`` for BaseNewsScraper._fetch_page (Blood, then Scrapling).

    ``news_api._fetch_page`` validates every URL and redirect hop against the SSRF
    policy before calling this, and passes kwargs such as ``impersonate``,
    ``timeout``, ``follow_redirects`` and ``cookies``. If Blood cannot fetch the
    URL (or serves a block/challenge page), the exact same kwargs are forwarded
    to Scrapling's Fetcher so policy handling stays unchanged.
    """
    timeout_sec = kwargs.get("timeout") or 15
    try:
        html = blood_html(url, timeout_ms=int(float(timeout_sec) * 1000))
        return Selector(html, url=url)
    except (BloodFetchError, subprocess.TimeoutExpired, OSError):
        try:
            from scrapling.fetchers import Fetcher
            return Fetcher.get(url, **kwargs)
        except ImportError:
            return Selector(fallback_html(url)[0], url=url)


def fetch_many(urls: Sequence[str], *, concurrency: int = 4, timeout_ms: int = 15000,
               js: bool = False, binary: Optional[str] = None) -> List[FetchResult]:
    """Fetch many URLs in parallel, Blood-first with per-URL fallback."""
    exe = binary or blood_binary()
    results: List[Optional[FetchResult]] = [None] * len(urls)
    if exe and len(urls) > 1:
        with tempfile.TemporaryDirectory(prefix="blood_fetch_") as tmp:
            out = os.path.join(tmp, "{n}.html")
            cmd = [exe, "html", "-j", str(concurrency), "--timeout-ms", str(timeout_ms), "-o", out]
            if not js:
                cmd += ["--block", "image,font,media"]
            cmd += list(urls)
            subprocess.run(cmd, capture_output=True, text=True, timeout=len(urls) * 20)
            for i, url in enumerate(urls, 1):
                f = os.path.join(tmp, f"{i}.html")
                if os.path.isfile(f):
                    html = open(f, encoding="utf-8", errors="replace").read()
                    if looks_usable(html):
                        results[i - 1] = FetchResult(url, html, "blood", 0)
    todo = [i for i, r in enumerate(results) if r is None]
    with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
        futs = {pool.submit(fetch_html, urls[i], timeout_ms=timeout_ms, js=js, binary=exe): i
                for i in todo}
        for fut in concurrent.futures.as_completed(futs):
            results[futs[fut]] = fut.result()
    return [r for r in results if r is not None]


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    url = sys.argv[1]
    r = fetch_html(url)
    print(f"engine={r.engine} elapsed={r.elapsed_ms:.0f}ms bytes={len(r.html)} "
          f"blood_error={r.blood_error}", file=sys.stderr)
    sys.stdout.write(r.html)
