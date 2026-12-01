# MT5 Registration Handshake Verification Archive

- Date: 2026-12-01
- Scope: isolated local MT5 bridge registration race repair
- Production code changed: no
- Real terminal traffic: no
- Test exclusions: none
- Sleep-based readiness: none

## Harness contract

The test allocates a per-run loopback port, starts the CLI subprocess that owns the bridge server, connects the local mock terminal, and waits for the actual `REGISTER_ACK` message before consuming the CLI result. A daemon or CLI exit before that handshake is a failure.

## Focused verification

Command:

```bash
env -u SOVEREIGN_TEST_FAILURE_LOG TMPDIR=/dev/shm node --test --test-concurrency=1 tests/scripts/integration/mt5/mt5_sv_console_pipeline.test.js
```

Result: 1 test passed, 0 failed.

## Complete aggregate

Command:

```bash
env -u SOVEREIGN_TEST_FAILURE_LOG TMPDIR=/dev/shm ALPACA_CONTRACT_ROOT=/dev/shm/finance-114-compiled-bsawuq node tests/run_node_tests.js --test-concurrency=1
```

Result: exit 0; 1,801 tests, 1,792 passed, 0 failed, 0 cancelled, 9 skipped.

The aggregate log contains the MT5 pipeline pass at line 2744.

## Evidence hashes

- `complete-aggregate.log`: 0467092c891df3d75b6014ee37b6f0e615aa1759c82d419e90677ff0e30f0f69
- `complete-aggregate.exit`: 9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa
- `focused-mt5.log`: df940258b0469f392b30a59837b55458ef6282fcf7791da2987e2002ffa8b67b
- `tests/scripts/integration/mt5/mt5_sv_console_pipeline.test.js`: 6c732d273b44e9b57ac59461e1ebd075a9dc224d71b917e7be0f35726b6b8786

## Final integrity checks

- `git diff --check`: passed
- `node --check tests/scripts/integration/mt5/mt5_sv_console_pipeline.test.js`: passed
- `anti-cheat-enforcer --diff --require-tests`: passed with 0 strikes
