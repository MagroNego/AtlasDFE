#!/usr/bin/env bash
set -euo pipefail

git archive --format=zip --prefix=AtlasDFE/ --output="${1:?Informe o caminho do ZIP}" HEAD -- \
  README.md RELEASE_NOTES.md docs/implantacao-atlas.md docs/paridade-atlas-python.md docs/benchmark-atlas-csharp.md \
  tests/benchmarks/atlas_http.py .dockerignore .gitignore \
  docker-compose.yml compose.prd.yml Atlas.slnx Directory.Build.props global.json backend frontend infra secrets/.gitkeep
