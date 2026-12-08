"""The web pages must load under the Content-Security-Policy in render.yaml."""
import re
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

from django.conf import settings
from django.test import SimpleTestCase

WEB_DIR = Path(settings.BASE_DIR) / "Campus Eligtas"
RENDER_YAML = Path(settings.BASE_DIR) / "render.yaml"


def csp_sources():
    """{directive: [sources]} from the Content-Security-Policy in render.yaml."""
    text = RENDER_YAML.read_text(encoding="utf-8")
    block = text.split("name: Content-Security-Policy", 1)[1]
    directives = {}
    for match in re.finditer(r"^\s+([a-z-]+-src) ([^;\n]+);?$", block, re.M):
        directives.setdefault(match.group(1), match.group(2).split())
    return directives


def allowed(url, sources):
    host = urlsplit(url).hostname
    for source in sources:
        if not source.startswith("https://"):
            continue
        allowed_host = source[len("https://"):].rstrip("/")
        if allowed_host.startswith("*."):
            if host.endswith(allowed_host[1:]):
                return True
        elif host == allowed_host:
            return True
    return False


class ExternalFiles(HTMLParser):
    def __init__(self):
        super().__init__()
        self.styles, self.scripts = [], []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "link" and "stylesheet" in (attrs.get("rel") or "") and attrs.get("href", "").startswith("http"):
            self.styles.append(attrs["href"])
        if tag == "script" and (attrs.get("src") or "").startswith("http"):
            self.scripts.append(attrs["src"])


class WebPageCspTests(SimpleTestCase):
    def test_every_page_stylesheet_and_script_is_allowed(self):
        csp = csp_sources()
        pages = sorted(WEB_DIR.glob("*.html"))
        self.assertTrue(pages)
        blocked = []
        for page in pages:
            parser = ExternalFiles()
            parser.feed(page.read_text(encoding="utf-8"))
            blocked += [f"{page.name}: style {url}" for url in parser.styles if not allowed(url, csp["style-src"])]
            blocked += [f"{page.name}: script {url}" for url in parser.scripts if not allowed(url, csp["script-src"])]
        self.assertEqual(blocked, [])

    def test_pages_may_reach_the_production_api(self):
        config = (WEB_DIR / "js" / "config.js").read_text(encoding="utf-8")
        api = re.search(r'production:\s*"(https://[^"]+)"', config).group(1)
        host = urlsplit(api).hostname
        connect = csp_sources()["connect-src"]
        self.assertIn(f"https://{host}", connect)
        self.assertIn(f"wss://{host}", connect)
        api_env = RENDER_YAML.read_text(encoding="utf-8")
        self.assertRegex(api_env, rf"key: ALLOWED_HOSTS\s+value: {re.escape(host)}\b")
