# before-tower-stall

- terminals: 4
- rounds: 10
- sizes: 1024, 7168, 16384, 49152
- sends: parallel
- busyFirst: 400 ms
- readDelayMs: 2
- stallTower: 60/20 ms (360 cycles)
- stallShellper: 0/0 ms (0 cycles)
- stallReader: 0/0 ms (0 cycles)
- platform: darwin
- node: v26.15.0

**39/40 whole**, 1 damaged.

| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | first byte → Enter | markers | missing (offset+bytes, piece) | pieces arrived | result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 1024 | 1174 | 3 | held busy:user-text | – | 4 (504) | 90 ms | begin+end+enter | – | in order | whole |
| 0 | 1 | 7168 | 7318 | 15 | delivered | true | 11 (1022) | 157 ms | begin+end+enter | – | in order | whole |
| 0 | 2 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 249 ms | begin+end+enter | – | in order | whole |
| 0 | 3 | 49152 | 49302 | 99 | delivered | true | 55 (1022) | 571 ms | begin+end+enter | – | in order | whole |
| 1 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 11 (1022) | 161 ms | begin+end+enter | – | in order | whole |
| 1 | 1 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 245 ms | begin+end+enter | – | in order | whole |
| 1 | 2 | 49152 | 49302 | 99 | delivered | true | 57 (1022) | 571 ms | begin+end+enter | – | in order | whole |
| 1 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
| 2 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 21 (1022) | 246 ms | begin+end+enter | – | in order | whole |
| 2 | 1 | 49152 | 49301 | 99 | delivered | true | 59 (1022) | 573 ms | begin+end+enter | – | in order | whole |
| 2 | 2 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
| 2 | 3 | 7168 | 7318 | 15 | delivered | true | 11 (1022) | 152 ms | begin+end+enter | – | in order | whole |
| 3 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 59 (1022) | 570 ms | begin+end+enter | – | in order | whole |
| 3 | 1 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 89 ms | begin+end+enter | – | in order | whole |
| 3 | 2 | 7168 | 7318 | 15 | delivered | true | 11 (1022) | 160 ms | begin+end+enter | – | in order | whole |
| 3 | 3 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 246 ms | begin+end+enter | – | in order | whole |
| 4 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 4 (505) | 90 ms | begin+end+enter | – | in order | whole |
| 4 | 1 | 7168 | 7318 | 15 | delivered | true | 11 (1022) | 161 ms | begin+end+enter | – | in order | whole |
| 4 | 2 | 16384 | 16533 | 34 | delivered | true | 21 (1022) | 246 ms | begin+end+enter | – | in order | whole |
| 4 | 3 | 49152 | 49302 | 99 | delivered | true | 59 (1022) | 572 ms | begin+end+enter | – | in order | whole |
| 5 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 11 (1022) | 162 ms | begin+end+enter | – | in order | whole |
| 5 | 1 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 245 ms | begin+end+enter | – | in order | whole |
| 5 | 2 | 49152 | 49302 | 99 | delivered | true | 58 (1022) | 570 ms | begin+end+enter | 1500+500 (p3), 2500+2701 (p5), 9494+500 (p18+494); extra 3701 B | 0…2,4,3,5…18,20,19,21…98 | **DAMAGED** |
| 5 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 91 ms | begin+end+enter | – | in order | whole |
| 6 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 22 (1022) | 247 ms | begin+end+enter | – | in order | whole |
| 6 | 1 | 49152 | 49301 | 99 | delivered | true | 59 (1022) | 579 ms | begin+end+enter | – | in order | whole |
| 6 | 2 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
| 6 | 3 | 7168 | 7318 | 15 | delivered | true | 11 (1022) | 160 ms | begin+end+enter | – | in order | whole |
| 7 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 59 (1022) | 574 ms | begin+end+enter | – | in order | whole |
| 7 | 1 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
| 7 | 2 | 7168 | 7318 | 15 | delivered | true | 11 (1022) | 159 ms | begin+end+enter | – | in order | whole |
| 7 | 3 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 247 ms | begin+end+enter | – | in order | whole |
| 8 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 4 (506) | 92 ms | begin+end+enter | – | in order | whole |
| 8 | 1 | 7168 | 7318 | 15 | delivered | true | 10 (1022) | 155 ms | begin+end+enter | – | in order | whole |
| 8 | 2 | 16384 | 16533 | 34 | delivered | true | 20 (1022) | 246 ms | begin+end+enter | – | in order | whole |
| 8 | 3 | 49152 | 49302 | 99 | delivered | true | 56 (1022) | 572 ms | begin+end+enter | – | in order | whole |
| 9 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 11 (1022) | 161 ms | begin+end+enter | – | in order | whole |
| 9 | 1 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 245 ms | begin+end+enter | – | in order | whole |
| 9 | 2 | 49152 | 49302 | 99 | delivered | true | 59 (1022) | 572 ms | begin+end+enter | – | in order | whole |
| 9 | 3 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 90 ms | begin+end+enter | – | in order | whole |
