# Evaluation

## Synthetic
`npm run replay` runs the 11 fixtures in `eval/fixtures11`. These are hand-written and prove only that the detectors fire on the shapes they were designed for.

## Real sessions (SWE-chat)
Source: SALT-NLP/SWE-chat (ODC-BY 1.0), https://huggingface.co/datasets/SALT-NLP/SWE-chat. Not redistributed here.

- 462 sessions sampled; 436 scored; 1,632 candidate windows.
- 100 windows hand-labelled (seeded sample) over 57 sessions: 91 HEALTHY, 3 STUCK, 3 UNSURE, 3 DISAGREE. With 3 STUCK, a catch rate is not measurable.
- 40 of 170 R1b-suspect windows hand-labelled: 0 STUCK, 2 UNSURE, 38 HEALTHY.
- Labels are frozen at tag `labels-frozen`.
- Full history: `docs/learn.md`.
