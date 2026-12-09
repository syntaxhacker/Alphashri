# Secrets & credential hygiene

Nothing in this repo should ever need a committed credential. This page is the
short version of the rules; the automated guard is
`tests/test_no_committed_secrets.py`.

## Never commit

| Kind | Examples |
| --- | --- |
| Env files with real values | `.env`, `.env.local`, `.env.production`, `.env.staging` |
| Broker/API tokens | Upstox analytics JWT (`ana.txt`, `.upstox_token.json`), Fyers/IndMoney tokens |
| Keys and certificates | `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`, `id_ed25519` |
| CLI credential stores | `.netrc`, `.pgpass`, `.npmrc` with a token, `.pypirc`, `secrets.toml` |
| Cookies / session blobs | TradingView cookies, Telegram bot tokens |

Only example files with placeholders are tracked: `.env.example`,
`*.env.example`. A placeholder should read like `replace-me-with-...`, never a
working default that someone might copy into production.

## Where real values go

- Local: your own `.env` (ignored) or exported environment variables.
- CI/GitHub Actions: repository or environment secrets, referenced as
  `${{ secrets.NAME }}` in the workflow.
- The app reads them through `config.py` / `api/upstox_token.py`; never inline a
  literal in code, tests or docs.

Before adding a new secret-bearing file, confirm it is ignored:

```bash
git check-ignore -v path/to/file      # prints the matching .gitignore rule
git status --porcelain               # must not list it
```

## If a credential leaks

1. **Rotate it first** (revoke/regenerate at the broker or provider). Assume a
   pushed secret is compromised even if the commit is deleted.
2. Remove the file from the index (`git rm --cached`) and add a `.gitignore`
   rule.
3. Tell the maintainer before any history rewrite - do not rewrite history
   yourself, and never force-push a shared branch.

## Guard

```bash
cd stock-screener-ui
.venv/bin/python -m pytest tests/test_no_committed_secrets.py -q
```

It scans every tracked file for JWT-shaped strings, private-key headers, known
token prefixes and `UPSTOX_*`/`JWT_SECRET` assignments, and fails on
secret-bearing filenames (`.env`, `*.pem`, `ana.txt`, ...). Failures print only
`path:line: pattern` - the matched value is masked. GitGuardian runs the same
class of check in CI.
