"""
SSRF guards for user-supplied news article URLs.

Every case is mocked: the resolver is a fake dict and the transport is a
fake callable, so no real DNS or internal/metadata host is ever touched.
"""

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent / "moneycontrol-scraper"))

pytestmark = pytest.mark.unit

PUBLIC_IP = "93.184.216.34"  # example.com-style public address (fixture only)
METADATA_IP = "169.254.169.254"  # cloud metadata link-local (fixture only)


def fake_resolver(mapping):
    def resolve(host, port):
        if host not in mapping:
            raise OSError(f"fake DNS: no entry for {host}")
        return list(mapping[host])

    return resolve


def fake_response(status=200, body=b"<html><h1>Headline</h1><p>body</p></html>",
                  headers=None, url="https://public.example/news/1"):
    return SimpleNamespace(
        status=status, body=body, url=url,
        headers=headers if headers is not None else {"Content-Type": "text/html; charset=utf-8"},
    )


class RecordingFetcher:
    def __init__(self, responses):
        self.responses = responses  # url -> response, or callable(url) -> response
        self.calls = []

    def __call__(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if callable(self.responses):
            return self.responses(url)
        return self.responses[url]


@pytest.fixture
def public_resolver():
    return fake_resolver({"public.example": [PUBLIC_IP], "news.example": [PUBLIC_IP]})


class TestValidatePublicUrl:
    def test_public_host_passes(self):
        from news_ssrf import validate_public_url

        parsed = validate_public_url(
            "https://public.example/news/1", resolver=fake_resolver({"public.example": [PUBLIC_IP]})
        )
        assert parsed.hostname == "public.example"

    def test_private_ip_host_rejected(self):
        from news_ssrf import SsrfBlockedError, validate_public_url

        with pytest.raises(SsrfBlockedError):
            validate_public_url(
                "https://internal.example/news",
                resolver=fake_resolver({"internal.example": ["10.0.0.5"]}),
            )

    def test_mixed_public_and_private_records_rejected(self):
        from news_ssrf import SsrfBlockedError, validate_public_url

        with pytest.raises(SsrfBlockedError):
            validate_public_url(
                "https://mixed.example/news",
                resolver=fake_resolver({"mixed.example": [PUBLIC_IP, "192.168.1.1"]}),
            )

    def test_loopback_literal_rejected_without_dns(self):
        from news_ssrf import SsrfBlockedError, validate_public_url

        def explode(host, port):
            raise AssertionError("literal IPs must not need DNS")

        with pytest.raises(SsrfBlockedError):
            validate_public_url("http://127.0.0.1:8765/health", resolver=explode)

    def test_metadata_ip_literal_rejected_without_dns(self):
        from news_ssrf import SsrfBlockedError, validate_public_url

        def explode(host, port):
            raise AssertionError("literal IPs must not need DNS")

        with pytest.raises(SsrfBlockedError):
            validate_public_url(f"http://{METADATA_IP}/latest/meta-data/", resolver=explode)

    @pytest.mark.parametrize("url", [
        "http://[::1]/admin",
        "http://[fd00::1]/admin",
        "http://[fe80::1]/admin",
        "http://0.0.0.0/admin",
        "http://100.64.0.1/admin",
    ])
    def test_non_global_literals_rejected(self, url):
        from news_ssrf import SsrfBlockedError, validate_public_url

        with pytest.raises(SsrfBlockedError):
            validate_public_url(url, resolver=fake_resolver({}))

    @pytest.mark.parametrize("url", [
        "file:///etc/passwd",
        "ftp://public.example/file",
        "gopher://public.example/1",
        "dict://public.example/words",
        "//public.example/news",  # scheme-relative: no explicit http/https
        "public.example/news",  # no scheme/host at all
    ])
    def test_non_http_schemes_rejected(self, url):
        from news_ssrf import SsrfBlockedError, validate_public_url

        with pytest.raises(SsrfBlockedError):
            validate_public_url(url, resolver=fake_resolver({"public.example": [PUBLIC_IP]}))

    @pytest.mark.parametrize("url", [
        "https://user:pass@public.example/news",
        "https://user@public.example/news",
    ])
    def test_userinfo_rejected(self, url):
        from news_ssrf import SsrfBlockedError, validate_public_url

        with pytest.raises(SsrfBlockedError):
            validate_public_url(url, resolver=fake_resolver({"public.example": [PUBLIC_IP]}))

    @pytest.mark.parametrize("url", [
        "http://localhost/news",
        "http://svc.localhost/news",
        "http://2130706433/news",  # decimal 127.0.0.1
        "http://0x7f000001/news",  # hex 127.0.0.1
        "http://0177.0.0.1/news",  # octal 127.0.0.1
    ])
    def test_loopback_alias_and_obfuscated_ip_rejected(self, url):
        from news_ssrf import SsrfBlockedError, validate_public_url

        with pytest.raises(SsrfBlockedError):
            validate_public_url(url, resolver=fake_resolver({"public.example": [PUBLIC_IP]}))

    def test_dns_failure_fails_closed(self):
        from news_ssrf import SsrfBlockedError, validate_public_url

        def boom(host, port):
            raise OSError("nxdomain")

        with pytest.raises(SsrfBlockedError):
            validate_public_url("https://missing.example/news", resolver=boom)

    def test_public_ip_literal_passes(self):
        from news_ssrf import validate_public_url

        parsed = validate_public_url(f"https://{PUBLIC_IP}/news", resolver=fake_resolver({}))
        assert parsed.hostname == PUBLIC_IP


class TestFetchPageGuards:
    def _scraper(self):
        from news_api import BaseNewsScraper

        return BaseNewsScraper()

    def test_public_host_passes_with_mocked_transport(self, public_resolver):
        fetch = RecordingFetcher({"https://public.example/news/1": fake_response()})
        page = self._scraper()._fetch_page(
            "https://public.example/news/1", fetcher=fetch, resolver=public_resolver
        )
        assert page is not None
        assert page.status == 200
        _, kwargs = fetch.calls[0]
        assert kwargs.get("impersonate") == "chrome"
        assert kwargs.get("follow_redirects") is False
        assert kwargs.get("timeout")  # explicit timeout, not the library default

    def test_private_host_never_reaches_transport(self):
        from news_ssrf import SsrfBlockedError

        fetch = RecordingFetcher({})
        with pytest.raises(SsrfBlockedError):
            self._scraper()._fetch_page(
                "https://internal.example/news",
                fetcher=fetch,
                resolver=fake_resolver({"internal.example": ["172.16.0.9"]}),
            )
        assert fetch.calls == []

    def test_redirect_to_private_rejected_and_not_fetched(self, public_resolver):
        from news_ssrf import SsrfBlockedError

        def route(url):
            if url == "https://public.example/news/1":
                return fake_response(
                    status=302, body=b"",
                    headers={"Location": "https://internal.example/secret"},
                )
            raise AssertionError(f"redirect target must not be fetched: {url}")

        resolver = fake_resolver({
            "public.example": [PUBLIC_IP],
            "internal.example": ["127.0.0.1"],
        })
        fetch = RecordingFetcher(route)
        with pytest.raises(SsrfBlockedError):
            self._scraper()._fetch_page(
                "https://public.example/news/1", fetcher=fetch, resolver=resolver
            )
        assert len(fetch.calls) == 1

    def test_redirect_to_public_followed_and_revalidated(self, public_resolver):
        def route(url):
            if url == "https://public.example/news/old":
                return fake_response(
                    status=301, body=b"",
                    headers={"Location": "https://news.example/news/new"},
                    url=url,
                )
            return fake_response(url=url)

        fetch = RecordingFetcher(route)
        page = self._scraper()._fetch_page(
            "https://public.example/news/old", fetcher=fetch, resolver=public_resolver
        )
        assert page.status == 200
        assert [u for u, _ in fetch.calls] == [
            "https://public.example/news/old",
            "https://news.example/news/new",
        ]

    def test_too_many_redirects_rejected(self, public_resolver):
        def route(url):
            return fake_response(status=302, body=b"", headers={"Location": "/loop"}, url=url)

        fetch = RecordingFetcher(route)
        page = self._scraper()._fetch_page(
            "https://public.example/loop", fetcher=fetch, resolver=public_resolver,
            max_redirects=3,
        )
        assert page is None
        assert len(fetch.calls) == 4  # initial + 3 followed redirects, then stop

    def test_oversize_content_length_aborts(self, public_resolver):
        from news_ssrf import SsrfBlockedError

        fetch = RecordingFetcher({
            "https://public.example/big": fake_response(
                headers={"Content-Type": "text/html", "Content-Length": "999999999"},
            )
        })
        with pytest.raises(SsrfBlockedError):
            self._scraper()._fetch_page(
                "https://public.example/big", fetcher=fetch, resolver=public_resolver,
                max_bytes=1024,
            )

    def test_oversize_body_aborts(self, public_resolver):
        from news_ssrf import SsrfBlockedError

        fetch = RecordingFetcher({
            "https://public.example/big": fake_response(body=b"x" * 2048),
        })
        with pytest.raises(SsrfBlockedError):
            self._scraper()._fetch_page(
                "https://public.example/big", fetcher=fetch, resolver=public_resolver,
                max_bytes=1024,
            )

    def test_fetch_article_content_surfaces_blocked_error(self):
        from news_ssrf import SsrfBlockedError

        with patch(
            'news_api.validate_public_url',
            side_effect=SsrfBlockedError("Blocked URL: nope"),
        ):
            result = self._scraper().fetch_article_content("https://internal.example/x")
        assert result["error"].startswith("Blocked URL:")
        assert result["sourceUrl"] == "https://internal.example/x"

    def test_non_html_content_type_rejected(self, public_resolver):
        from news_ssrf import SsrfBlockedError

        fetch = RecordingFetcher({
            "https://public.example/bin": fake_response(
                headers={"Content-Type": "application/octet-stream"}, body=b"\x00\x01",
            )
        })
        with pytest.raises(SsrfBlockedError):
            self._scraper()._fetch_page(
                "https://public.example/bin", fetcher=fetch, resolver=public_resolver
            )


class TestArticleEndpointSsrfMapping:
    @pytest.fixture(autouse=True)
    def _auth_override(self):
        from types import SimpleNamespace

        from api.auth import get_current_user
        from api_server_fastapi import app

        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
            id=1, email="test@example.com"
        )
        yield
        app.dependency_overrides.pop(get_current_user, None)

    def test_blocked_article_url_returns_400(self, client):
        mock_fetch = Mock(return_value={"error": "Blocked URL: host resolves to a non-public IP"})
        with patch('api_server_fastapi._news_available', True):
            with patch('api_server_fastapi.fetch_article_content', mock_fetch):
                with patch('cache.redis_client.cache_get', return_value=None):
                    response = client.get("/api/news/article?url=https://internal.example/x")
        assert response.status_code == 400
        assert "Blocked URL" in response.json()["detail"]

    def test_blocked_analyze_url_returns_400(self, client):
        mock_fetch = Mock(return_value={"error": "Blocked URL: scheme not allowed"})
        with patch('api_server_fastapi._news_available', True):
            with patch('api_server_fastapi._llm_available', True):
                with patch('api_server_fastapi.fetch_article_content', mock_fetch):
                    with patch('cache.redis_client.is_cache_available', return_value=False):
                        response = client.get("/api/news/analyze?url=file:///etc/passwd")
        assert response.status_code == 400
        assert "Blocked URL" in response.json()["detail"]

    def test_generic_fetch_error_still_500(self, client):
        mock_fetch = Mock(return_value={"error": "Failed to fetch article"})
        with patch('api_server_fastapi._news_available', True):
            with patch('api_server_fastapi.fetch_article_content', mock_fetch):
                with patch('cache.redis_client.cache_get', return_value=None):
                    response = client.get("/api/news/article?url=https://public.example/news")
        assert response.status_code == 500
