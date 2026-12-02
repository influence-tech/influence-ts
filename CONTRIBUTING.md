# Contributing

Thank you for helping with `@influence-tech/client`. Bug reports, fixes and documentation improvements are welcome.

## Report a problem

Open an issue at https://github.com/influence-tech/influence-ts/issues with:

- the package version (`npm ls @influence-tech/client`) and the Node.js version;
- what you called, what you expected, and what happened;
- the `requestId` and `code` of any `APIError`.

Never paste an API key or a webhook secret in an issue. For a security problem, email security@influence.tech instead of opening an issue.

## Set up

You need Node.js 18 or later and npm.

```bash
git clone https://github.com/influence-tech/influence-ts.git
cd influence-ts
npm ci
```

## Checks

Run these before you open a pull request; CI runs the same steps on Node.js 18, 20 and 22.

```bash
npm run typecheck   # strict TypeScript on src, test and examples
npm test            # vitest, with a mock fetch and fake timers: no network, no API key
npm run build       # tsup: dist/index.js (ESM), dist/index.cjs (CJS) and the .d.ts files
npm run smoke       # loads the built ESM and CJS through the exports map and checks a signature vector
npm pack --dry-run  # the package must contain only dist, README, LICENSE and CHANGELOG
```

## Guidelines

- **No runtime dependencies.** Use the global `fetch` and `AbortController`, and `node:crypto`.
- **Types follow the API.** The shapes in `src/types.ts` mirror REST v1 field for field. Change them only when the API changes, and say so in the changelog.
- **Tests come with every change.** Use the helpers in `test/helpers.ts` (`mockFetch`, `json`, `errorBody`) and realistic API bodies. Control time with `vi.useFakeTimers()` and `vi.advanceTimersByTimeAsync()`; never wait on real timers.
- **Errors explain themselves.** A new error code gets a hint that tells the user what to do next.
- **Docs stay in step.** A new or changed method needs its README section and a CHANGELOG entry under an "Unreleased" heading.
- Keep pull requests focused: one change per pull request, with a clear description.

## Project layout

```
src/
  client.ts     createInfluenceClient, config, the default client and the resources
  core.ts       HTTP transport: headers, timeouts, retries and backoff
  errors.ts     error classes and the status mapping
  types.ts      REST v1 request and response types
  webhooks.ts   signature checks and typed events
  version.ts    the package version, sent in the User-Agent
test/           vitest suites
examples/       runnable scripts
scripts/        smoke test of the built package
```

## Releases

Maintainers release from `main`: bump `version` in `package.json` and `src/version.ts`, move the "Unreleased" changelog entries under the new version and date, then publish with `npm publish` (which runs every check first).

By contributing, you agree that your contributions are licensed under the MIT License of this project.
