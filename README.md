# PNG Squeeze

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/gransi981-crypto/make-fun-png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/gransi981-crypto/make-fun-png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG re-encoder for the [make.fun bounty "Squeeze screenshots into the smallest PNG"](https://make.fun/bounty/png-squeeze-01-run-20261127): one program answers 8 screenshots of 1280×720 RGBA, writing each back as a PNG in as few bytes as possible — every pixel exact, fully transparent pixels included.

## How it works

`main.ts` (Node 22, no dependencies, deterministic) runs one pass per image:

1. **Decode** the stored RGBA input PNG (zlib inflate + unfilter).
2. **Analyse** the pixels: distinct colours, grey-ness, alpha shape.
3. **Pick the smallest exact colour type**: palette (≤256 colours, with `tRNS` when any alpha is below 255), grey, grey+alpha, RGB, or RGBA.
4. **Search** the encoding space by real compressed size: three palette orders (frequency, luminance, greedy nearest-neighbour chain) × five filter strategies (per-row adaptive by minimum absolute filtered bytes, plus fixed Paeth / Up / Sub / Average), keeping the smallest.
5. **Deflate** at level 9, trying three zlib settings on the winner and keeping the smallest.

Everything is a fixed function of the input pixels — no clock, no randomness — so two runs write identical bytes.

## Practice-set result

On the kit's practice set (8 instances), scored with the kit's own scorer:

| instance | theme | bytes | points |
|----------|-------|-------|--------|
| i001 | flat | 13,700 | 659 |
| i002 | rich | 53,364 | 687 |
| i003 | alpha | 107,297 | 670 |
| i004 | grey | 111,713 | 659 |
| i005 | flat | 17,993 | 691 |
| i006 | rich | 179,466 | 688 |
| i007 | alpha | 72,015 | 587 |
| i008 | grey | 27,405 | 652 |

**Total: 661,611 of 1,000,000** — against the house baseline (make.fun's fixed-paeth 1.0.0) at **420,399** on the same set. All 8 instances answered exactly, in ~20 s for the whole set (wall budget 60 s).

## Local run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
