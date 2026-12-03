# linea-plugin-runner

The only LINEA container that holds the Docker socket: it starts, stops and shows the logs of the services of the plugins when the server asks. Optional (Compose profile `plugins`); never publish its port.

Part of [LINEA](https://github.com/lbdudc/linea), lifecycle management for software product lines. These images are meant to run together:

```bash
git clone https://github.com/lbdudc/linea && cd linea/deploy && ./install.sh
```

- Tags: the release version (`X.Y.Z`), `X.Y` and `latest`; amd64 and arm64.
- The same images are on GitHub: `ghcr.io/lbdudc/linea-plugin-runner`.
- [Documentation](https://lbdudc.github.io/linea-web/) · [Source](https://github.com/lbdudc/linea) · Apache-2.0
