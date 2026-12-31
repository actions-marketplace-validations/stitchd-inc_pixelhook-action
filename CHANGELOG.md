# Changelog

## 2.0.0 (2026-12-31)

Breaking:

- Removed the `audit` and `compare` modes, because Pixelhook's API no longer has them, and with them the
  inputs `url`, `min-score` and `profiles` and the output `audit-scores`.
- To audit a page, use capture mode with `formats: audit` (1 extra credit). The report is saved as
  `.audit.json`. There is no score gate anymore: check the file in your own step.
- To see a page on several devices, use capture mode with `device-profiles`.

## 1.2.1 (2026-12-29)

- Compare mode: the step fails when a device failed. It passed before, even for a page that was down.
- README: `redaction.failOnError` in `capture-options`.

## 1.2.0 (2026-12-29)

- `min-score` fails the step when the audit does not finish, also with `fail-on-error: false`.
- A comma inside a URL no longer splits it.
- A preset's formats, device and full-page setting are used unless you set the inputs.
- The pull request comment is only updated when the token's owner wrote it.
- `base-url` must use `https`, except on `localhost`.
- Uses `@pixelhook/sdk` 3.4.0: `timeout-seconds` includes the retries of a status check, and a malformed
  API key is refused without printing it.

## 1.1.0 (2026-12-27)

- `formats` takes `accessibility`, saved as `.accessibility.json`. Uses `@pixelhook/sdk` 3.3.0.

## 1.0.3 (2026-12-27)

- Green Marketplace badge, to match the new logo.

## 1.0.2 (2026-12-21)

- Uses `@pixelhook/sdk` 3.2.0. The README shows `stealth`, `proxyMode` and `proxyCountry` in
  `capture-options`.

## 1.0.1 (2026-12-20)

- Fixed `action.yml`, which GitHub could not load: every workflow that used 1.0.0 failed before it ran.

## 1.0.0 (2026-12-20)

First release: capture, flow, audit and compare modes, a workflow artifact, a job summary and an optional
pull request comment.
