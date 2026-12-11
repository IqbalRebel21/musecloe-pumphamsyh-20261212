[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/IqbalRebel21/musecloe-pumphamsyh-20261212/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/IqbalRebel21/musecloe-pumphamsyh-20261212/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

# Pump.fun 6h Paper Sprint — guarded early-flow bot

Deterministic paper-trading bot for the [Pump.fun 6h Paper Sprint](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) (`pumpfun-replay/v2`, 10 SOL paper money, ranked by net PnL). Paper money only — no real funds, no wallet, no network.

## Strategy

Most fresh bonding curves collapse within seconds, so the bot never buys at launch. It watches each coin from its `CreateEvent` and enters only on broad, net-positive early flow: 2–45 slots old, ≥1.5 SOL real reserve, price up 5–55% from launch, ≥0.5 SOL net buying over the last 8 slots from ≥3 distinct buyers, no buyer above 40% of window buy volume, sells below 70% of buys, creator bought ≤2 SOL at launch and has not sold. Size is capped by the harness 1%-of-real-reserve buy cap (90% of it, max 0.12 SOL).

Exits are mechanical: take profit +18%, stop loss −9%, trailing stop (−7% from peak once up 8%), immediate exit on creator sell or a whale dump ≥40% of reserve, hard 240-slot time limit. A relaxed tier fires only in the second half of a 6-hour window while the traded-coin count lags the pace toward 22 coins, so the 20-coin guardrail holds even in quiet windows.

Parameters were tuned with a fast simulator over the kit's dev dataset (full 24h plus four 6h slices), then verified with the real local grader.

## Results (dev window, local grader)

| Metric | Value |
|---|---:|
| Net PnL | **+0.112 SOL** |
| Coins / round trips | 74 |
| Win rate | 37.8% |
| Max drawdown | 0.8% |
| Guardrails | met (≥20 coins, DD ≤ 50%) |
| Determinism | regrade reproduced byte for byte |

## Run

The grader runs `node /bot/main.ts` (Node ≥22.18, no build, no install). The protocol shim is vendored in `vendor/makefun-bot.ts` (the kit's `sdk/ts/makefun-bot.ts`).

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process --worktree
```

## Files

- `main.ts` — the whole bot: strategy + `runBot` entrypoint.
- `vendor/makefun-bot.ts` — protocol shim (kit SDK, vendored).

## License

MIT — see `LICENSE`.
