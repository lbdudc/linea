# linea-server

The API, the built-in git host and product generation. Carries the official plugins and metamodels. Needs MongoDB as a replica set.

Part of [LINEA](https://github.com/lbdudc/linea), lifecycle management for software product lines. These images are meant to run together:

```bash
git clone https://github.com/lbdudc/linea && cd linea/deploy && ./install.sh
```

- Tags: the release version (`X.Y.Z`), `X.Y` and `latest`; amd64 and arm64.
- The same images are on GitHub: `ghcr.io/lbdudc/linea-server`.
- [Documentation](https://lbdudc.github.io/linea-web/) · [Source](https://github.com/lbdudc/linea) · Apache-2.0
