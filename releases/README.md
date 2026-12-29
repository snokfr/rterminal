# rterminal releases

This folder keeps every published release. Each version has its own folder with the standalone executable, installers, release notes, and SHA-256 checksums. Releases are under the [MIT License](../LICENSE).

| Version | Release date | Highlights | Files | GitHub release |
| --- | --- | --- | --- | --- |
| v0.1.0 | 2026-12-29 | First public release: tabs, shell picker, admin and medium-integrity no-admin windows, links, search, opt-in control API, MIT license | [v0.1.0](v0.1.0/README.md) | [v0.1.0](https://github.com/snokfr/rterminal/releases/tag/v0.1.0) |

## Verify downloads

From this repository, run:

```bash
cd releases/v0.1.0
sha256sum -c SHA256SUMS.txt
```

On Windows without `sha256sum`, run `certutil -hashfile <file> SHA256` for each file and compare the result with `SHA256SUMS.txt`.

## Source code

Source code for each release is in the GitHub repository tags:

- <https://github.com/snokfr/rterminal>
- <https://github.com/snokfr/rterminal/releases>
