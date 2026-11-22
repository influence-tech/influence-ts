# Changelog

All notable changes to `@influence-tech/client` are listed here. The project follows [Semantic Versioning](https://semver.org/).

## 0.1.0 (2026-11-22)

### Added

- `createInfluenceClient(options)`: the client, with Bearer authentication, a key format check and `User-Agent: influence-ts/<version>`.
- `jobs.create()`, `jobs.get()`, `jobs.cancel()` and `jobs.list()`.
- `models.list()` and `models.find()`.
- `assets.get()`.
- `me()`: the key, the org and the credit balance.
- Retries of network errors, timeouts, 408, 429 and 5xx, with exponential backoff, jitter and `Retry-After`.
- `jobs.wait(id)`: polls a job until it is completed, failed, canceled or expired.
