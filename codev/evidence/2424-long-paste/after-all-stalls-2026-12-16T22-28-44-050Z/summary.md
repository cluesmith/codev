# after-all-stalls

- terminals: 4
- rounds: 10
- sizes: 1024, 7168, 16384, 49152
- sends: parallel
- busyFirst: 400 ms
- readDelayMs: 5
- stallTower: 60/20 ms (347 cycles)
- stallShellper: 45/15 ms (447 cycles)
- stallReader: 30/30 ms (447 cycles)
- platform: darwin
- node: v26.15.0

**40/40 whole**, 0 damaged.

| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | first byte → Enter | markers | missing (offset+bytes, piece) | pieces arrived | result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 1024 | 1174 | 3 | held busy:user-text | – | 3 (682) | 61 ms | begin+end+enter | – | in order | whole |
| 0 | 1 | 7168 | 7318 | 15 | delivered | true | 13 (1022) | 375 ms | begin+end+enter | – | in order | whole |
| 0 | 2 | 16384 | 16534 | 34 | delivered | true | 25 (1022) | 749 ms | begin+end+enter | – | in order | whole |
| 0 | 3 | 49152 | 49302 | 99 | delivered | true | 79 (1022) | 2060 ms | begin+end+enter | – | in order | whole |
| 1 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 13 (1022) | 309 ms | begin+end+enter | – | in order | whole |
| 1 | 1 | 16384 | 16534 | 34 | delivered | true | 29 (1022) | 737 ms | begin+end+enter | – | in order | whole |
| 1 | 2 | 49152 | 49302 | 99 | delivered | true | 80 (1022) | 2130 ms | begin+end+enter | – | in order | whole |
| 1 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 62 ms | begin+end+enter | – | in order | whole |
| 2 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 28 (1022) | 768 ms | begin+end+enter | – | in order | whole |
| 2 | 1 | 49152 | 49301 | 99 | delivered | true | 82 (1022) | 2150 ms | begin+end+enter | – | in order | whole |
| 2 | 2 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 60 ms | begin+end+enter | – | in order | whole |
| 2 | 3 | 7168 | 7318 | 15 | delivered | true | 14 (1022) | 373 ms | begin+end+enter | – | in order | whole |
| 3 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 80 (1022) | 2125 ms | begin+end+enter | – | in order | whole |
| 3 | 1 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 61 ms | begin+end+enter | – | in order | whole |
| 3 | 2 | 7168 | 7318 | 15 | delivered | true | 12 (1022) | 378 ms | begin+end+enter | – | in order | whole |
| 3 | 3 | 16384 | 16534 | 34 | delivered | true | 27 (1022) | 814 ms | begin+end+enter | – | in order | whole |
| 4 | 0 | 1024 | 1174 | 3 | held busy:composer-redraw | – | 3 (681) | 61 ms | begin+end+enter | – | in order | whole |
| 4 | 1 | 7168 | 7318 | 15 | delivered | true | 13 (1022) | 490 ms | begin+end+enter | – | in order | whole |
| 4 | 2 | 16384 | 16533 | 34 | delivered | true | 28 (1022) | 885 ms | begin+end+enter | – | in order | whole |
| 4 | 3 | 49152 | 49302 | 99 | delivered | true | 82 (1022) | 2316 ms | begin+end+enter | – | in order | whole |
| 5 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 11 (1022) | 310 ms | begin+end+enter | – | in order | whole |
| 5 | 1 | 16384 | 16534 | 34 | delivered | true | 25 (1022) | 795 ms | begin+end+enter | – | in order | whole |
| 5 | 2 | 49152 | 49302 | 99 | delivered | true | 68 (1022) | 2105 ms | begin+end+enter | – | in order | whole |
| 5 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 61 ms | begin+end+enter | – | in order | whole |
| 6 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 27 (1022) | 752 ms | begin+end+enter | – | in order | whole |
| 6 | 1 | 49152 | 49301 | 99 | delivered | true | 79 (1022) | 2140 ms | begin+end+enter | – | in order | whole |
| 6 | 2 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 70 ms | begin+end+enter | – | in order | whole |
| 6 | 3 | 7168 | 7318 | 15 | delivered | true | 13 (1000) | 380 ms | begin+end+enter | – | in order | whole |
| 7 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 74 (1022) | 2117 ms | begin+end+enter | – | in order | whole |
| 7 | 1 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 60 ms | begin+end+enter | – | in order | whole |
| 7 | 2 | 7168 | 7318 | 15 | delivered | true | 13 (1022) | 309 ms | begin+end+enter | – | in order | whole |
| 7 | 3 | 16384 | 16534 | 34 | delivered | true | 28 (1022) | 750 ms | begin+end+enter | – | in order | whole |
| 8 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 4 (506) | 183 ms | begin+end+enter | – | in order | whole |
| 8 | 1 | 7168 | 7318 | 15 | delivered | true | 13 (1022) | 313 ms | begin+end+enter | – | in order | whole |
| 8 | 2 | 16384 | 16533 | 34 | delivered | true | 28 (1022) | 755 ms | begin+end+enter | – | in order | whole |
| 8 | 3 | 49152 | 49302 | 99 | delivered | true | 79 (1022) | 2056 ms | begin+end+enter | – | in order | whole |
| 9 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 12 (1000) | 369 ms | begin+end+enter | – | in order | whole |
| 9 | 1 | 16384 | 16534 | 34 | delivered | true | 29 (1022) | 754 ms | begin+end+enter | – | in order | whole |
| 9 | 2 | 49152 | 49302 | 99 | delivered | true | 80 (1022) | 2125 ms | begin+end+enter | – | in order | whole |
| 9 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 59 ms | begin+end+enter | – | in order | whole |
