# ppsr/ — Express worker scripts

Production entrypoint is Express on port 3050 (`src/server.ts`), which spawns:

- `run.py`
- `rego_finder.py`
- `portbeacon.py`

`wa_checkout_controller.py` is used by `scripts/numbers-check/`.
