"""Verify that Next scripts in the served pages match the enforced CSP."""
from html.parser import HTMLParser
from pathlib import Path
import re
import sys


class Scripts(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self.tags.append(dict(attrs))


def check(stem):
    raw = Path(stem + ".headers").read_text()
    policies = re.findall(r"^content-security-policy:\s*([^\r\n]+)", raw, flags=re.I | re.M)
    assert len(policies) == 1, stem
    directive = next(part.strip() for part in policies[0].split(";") if part.strip().startswith("script-src "))
    assert "'unsafe-inline'" not in directive and "'unsafe-eval'" not in directive
    nonce = re.search(r"'nonce-([A-Za-z0-9+/=]+)'", directive)[1]
    assert re.search(r"^cache-control:.*\bno-store\b", raw, flags=re.I | re.M)

    scripts = Scripts()
    scripts.feed(Path(stem + ".html").read_text())
    assert scripts.tags
    assert any(tag.get("src", "").startswith("/_next/") for tag in scripts.tags)
    assert all(tag.get("nonce") == nonce for tag in scripts.tags if tag.get("type") != "application/ld+json")
    return nonce


first, second = sys.argv[1:]
assert check(first) != check(second)
print("CSP validada em duas rotas, incluindo scripts do Next.js e nonces distintos.")
