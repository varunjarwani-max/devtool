# Contributing

```
npm install
npm run build
npm test
```

- Node 18 or newer.
- Do not change detector thresholds or the label files under `eval/swe-chat/` (frozen at tag `labels-frozen`) without opening an issue first.
- Never commit raw or redacted session data. See `.gitignore` and `eval/swe-chat/README.md`.
- Anything that sends data off the machine must stay opt-in and ask for confirmation.
- Add or update tests with each behaviour change, and paste real command output in PR descriptions rather than summaries.
