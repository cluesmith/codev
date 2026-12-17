# after-tower-stall

- terminals: 4
- rounds: 10
- sizes: 1024, 7168, 16384, 49152
- sends: parallel
- busyFirst: 400 ms
- readDelayMs: 2
- stallTower: 60/20 ms (350 cycles)
- stallShellper: 0/0 ms (0 cycles)
- stallReader: 0/0 ms (0 cycles)
- platform: darwin
- node: v26.15.0

**40/40 whole**, 0 damaged.

| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | first byte → Enter | markers | missing (offset+bytes, piece) | pieces arrived | result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 1024 | 1174 | 3 | held busy:user-text | – | 4 (504) | 92 ms | begin+end+enter | – | in order | whole |
| 0 | 1 | 7168 | 7318 | 15 | delivered | true | 16 (504) | 337 ms | begin+end+enter | – | in order | whole |
| 0 | 2 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 751 ms | begin+end+enter | – | in order | whole |
| 0 | 3 | 49152 | 49302 | 99 | delivered | true | 100 (505) | 2079 ms | begin+end+enter | – | in order | whole |
| 1 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 16 (506) | 345 ms | begin+end+enter | – | in order | whole |
| 1 | 1 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 766 ms | begin+end+enter | – | in order | whole |
| 1 | 2 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 2176 ms | begin+end+enter | – | in order | whole |
| 1 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 94 ms | begin+end+enter | – | in order | whole |
| 2 | 0 | 16384 | 16534 | 34 | held busy:composer-redraw | – | 35 (504) | 746 ms | begin+end+enter | – | in order | whole |
| 2 | 1 | 49152 | 49301 | 99 | delivered | true | 100 (506) | 2148 ms | begin+end+enter | – | in order | whole |
| 2 | 2 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 83 ms | begin+end+enter | – | in order | whole |
| 2 | 3 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 349 ms | begin+end+enter | – | in order | whole |
| 3 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 100 (506) | 2188 ms | begin+end+enter | – | in order | whole |
| 3 | 1 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 94 ms | begin+end+enter | – | in order | whole |
| 3 | 2 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 340 ms | begin+end+enter | – | in order | whole |
| 3 | 3 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 739 ms | begin+end+enter | – | in order | whole |
| 4 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 4 (505) | 91 ms | begin+end+enter | – | in order | whole |
| 4 | 1 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 347 ms | begin+end+enter | – | in order | whole |
| 4 | 2 | 16384 | 16533 | 34 | delivered | true | 35 (505) | 754 ms | begin+end+enter | – | in order | whole |
| 4 | 3 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 2143 ms | begin+end+enter | – | in order | whole |
| 5 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 16 (506) | 339 ms | begin+end+enter | – | in order | whole |
| 5 | 1 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 749 ms | begin+end+enter | – | in order | whole |
| 5 | 2 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 2081 ms | begin+end+enter | – | in order | whole |
| 5 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 94 ms | begin+end+enter | – | in order | whole |
| 6 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 35 (504) | 740 ms | begin+end+enter | – | in order | whole |
| 6 | 1 | 49152 | 49301 | 99 | delivered | true | 100 (506) | 2079 ms | begin+end+enter | – | in order | whole |
| 6 | 2 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
| 6 | 3 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 342 ms | begin+end+enter | – | in order | whole |
| 7 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 100 (506) | 2111 ms | begin+end+enter | – | in order | whole |
| 7 | 1 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 91 ms | begin+end+enter | – | in order | whole |
| 7 | 2 | 7168 | 7318 | 15 | delivered | true | 16 (506) | 337 ms | begin+end+enter | – | in order | whole |
| 7 | 3 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 752 ms | begin+end+enter | – | in order | whole |
| 8 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 4 (506) | 92 ms | begin+end+enter | – | in order | whole |
| 8 | 1 | 7168 | 7318 | 15 | delivered | true | 16 (505) | 338 ms | begin+end+enter | – | in order | whole |
| 8 | 2 | 16384 | 16533 | 34 | delivered | true | 35 (506) | 745 ms | begin+end+enter | – | in order | whole |
| 8 | 3 | 49152 | 49302 | 99 | delivered | true | 100 (506) | 2077 ms | begin+end+enter | – | in order | whole |
| 9 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 16 (504) | 339 ms | begin+end+enter | – | in order | whole |
| 9 | 1 | 16384 | 16534 | 34 | delivered | true | 35 (506) | 749 ms | begin+end+enter | – | in order | whole |
| 9 | 2 | 49152 | 49302 | 99 | delivered | true | 100 (505) | 2150 ms | begin+end+enter | – | in order | whole |
| 9 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
