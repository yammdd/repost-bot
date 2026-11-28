## Summary
<!-- Briefly describe what changed and why. Link any related issue (e.g. Closes #12). -->


## Type of Change
- [ ] Bug fix (`fix`)
- [ ] New feature (`feat`)
- [ ] Refactor / cleanup (`refactor`)
- [ ] Documentation (`docs`)
- [ ] Tests (`test`)
- [ ] Build / CI / Deploy (`chore`)

## Changes Made
- 
- 

## Verification
- [ ] `python -m compileall -q bot.py cli.py health.py http_utils.py media.py models.py providers tests` passed
- [ ] `python -m unittest discover -s tests -v` passed locally
- [ ] Manually tested with `cli.py` or a dev Discord server (required for provider or UI changes)

## Security & Standards Checklist
- [ ] No secrets, `.env`, or local downloads included in the diff
- [ ] SSRF protection, streaming size limits, Pillow pixel caps, and mention sanitization preserved
- [ ] All code, comments, UI copy, and docs are plain English with no em-dashes or decorative emojis
- [ ] Changes follow `CONTRIBUTING.md` and `CODING_STANDARDS.md`

## Screenshots (if Discord UI changed)
<!-- Attach before/after screenshots for Components V2 card or button changes. -->
