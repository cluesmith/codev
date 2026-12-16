# after-no-stall

- terminals: 4
- rounds: 10
- sizes: 1024, 7168, 16384, 49152
- sends: parallel
- busyFirst: 400 ms
- readDelayMs: 2
- stallTower: 0/0 ms (0 cycles)
- stallShellper: 0/0 ms (0 cycles)
- stallReader: 0/0 ms (0 cycles)
- platform: darwin
- node: v26.15.0

**40/40 whole**, 0 damaged.

| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | first byte → Enter | markers | missing (offset+bytes, piece) | pieces arrived | result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 1024 | 1174 | 3 | held busy:user-text | – | 4 (504) | 96 ms | begin+end+enter | – | in order | whole |
| 0 | 1 | 7168 | 7318 | 15 | delivered | true | 16 (504) | 163 ms | begin+end+enter | – | in order | whole |
| 0 | 2 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 280 ms | begin+end+enter | – | in order | whole |
| 0 | 3 | 49152 | 49302 | 99 | delivered | true | 100 (505) | 669 ms | begin+end+enter | – | in order | whole |
| 1 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 16 (506) | 162 ms | begin+end+enter | – | in order | whole |
| 1 | 1 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 277 ms | begin+end+enter | – | in order | whole |
| 1 | 2 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 672 ms | begin+end+enter | – | in order | whole |
| 1 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 92 ms | begin+end+enter | – | in order | whole |
| 2 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 35 (504) | 282 ms | begin+end+enter | – | in order | whole |
| 2 | 1 | 49152 | 49301 | 99 | delivered | true | 100 (506) | 667 ms | begin+end+enter | – | in order | whole |
| 2 | 2 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 92 ms | begin+end+enter | – | in order | whole |
| 2 | 3 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 160 ms | begin+end+enter | – | in order | whole |
| 3 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 100 (506) | 685 ms | begin+end+enter | – | in order | whole |
| 3 | 1 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 93 ms | begin+end+enter | – | in order | whole |
| 3 | 2 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 163 ms | begin+end+enter | – | in order | whole |
| 3 | 3 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 272 ms | begin+end+enter | – | in order | whole |
| 4 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 4 (505) | 94 ms | begin+end+enter | – | in order | whole |
| 4 | 1 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 160 ms | begin+end+enter | – | in order | whole |
| 4 | 2 | 16384 | 16533 | 34 | delivered | true | 35 (505) | 281 ms | begin+end+enter | – | in order | whole |
| 4 | 3 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 672 ms | begin+end+enter | – | in order | whole |
| 5 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 16 (506) | 166 ms | begin+end+enter | – | in order | whole |
| 5 | 1 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 274 ms | begin+end+enter | – | in order | whole |
| 5 | 2 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 661 ms | begin+end+enter | – | in order | whole |
| 5 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
| 6 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 35 (504) | 280 ms | begin+end+enter | – | in order | whole |
| 6 | 1 | 49152 | 49301 | 99 | delivered | true | 100 (506) | 661 ms | begin+end+enter | – | in order | whole |
| 6 | 2 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 91 ms | begin+end+enter | – | in order | whole |
| 6 | 3 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 165 ms | begin+end+enter | – | in order | whole |
| 7 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 100 (506) | 676 ms | begin+end+enter | – | in order | whole |
| 7 | 1 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
| 7 | 2 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 163 ms | begin+end+enter | – | in order | whole |
| 7 | 3 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 277 ms | begin+end+enter | – | in order | whole |
| 8 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 4 (506) | 93 ms | begin+end+enter | – | in order | whole |
| 8 | 1 | 7168 | 7318 | 15 | delivered | true | 16 (505) | 163 ms | begin+end+enter | – | in order | whole |
| 8 | 2 | 16384 | 16533 | 34 | delivered | true | 35 (506) | 280 ms | begin+end+enter | – | in order | whole |
| 8 | 3 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 659 ms | begin+end+enter | – | in order | whole |
| 9 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 16 (504) | 160 ms | begin+end+enter | – | in order | whole |
| 9 | 1 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 276 ms | begin+end+enter | – | in order | whole |
| 9 | 2 | 49152 | 49302 | 99 | delivered | true | 100 (505) | 665 ms | begin+end+enter | – | in order | whole |
| 9 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 92 ms | begin+end+enter | – | in order | whole |
