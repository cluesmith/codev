# before-all-stalls

- terminals: 4
- rounds: 10
- sizes: 1024, 7168, 16384, 49152
- sends: parallel
- busyFirst: 400 ms
- readDelayMs: 5
- stallTower: 60/20 ms (356 cycles)
- stallShellper: 45/15 ms (461 cycles)
- stallReader: 30/30 ms (463 cycles)
- platform: darwin
- node: v26.15.0

**37/40 whole**, 3 damaged.

| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | first byte → Enter | markers | missing (offset+bytes, piece) | pieces arrived | result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 1024 | 1174 | 3 | held busy:user-text | – | 4 (504) | 124 ms | begin+end+enter | – | in order | whole |
| 0 | 1 | 7168 | 7318 | 15 | delivered | true | 9 (1022) | 138 ms | begin+end+enter | – | in order | whole |
| 0 | 2 | 16384 | 16534 | 34 | delivered | true | 20 (1022) | 315 ms | begin+end+enter | – | in order | whole |
| 0 | 3 | 49152 | 49302 | 99 | delivered | true | 58 (1022) | 917 ms | begin+end+enter | 996+499 (p1+496); extra 499 B | 0,1,3,2,4…98 | **DAMAGED** |
| 1 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 10 (1022) | 134 ms | begin+end+enter | – | in order | whole |
| 1 | 1 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 358 ms | begin+end+enter | – | in order | whole |
| 1 | 2 | 49152 | 49302 | 99 | delivered | true | 58 (1022) | 938 ms | begin+end+enter | – | in order | whole |
| 1 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 60 ms | begin+end+enter | – | in order | whole |
| 2 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 21 (1022) | 416 ms | begin+end+enter | – | in order | whole |
| 2 | 1 | 49152 | 49301 | 99 | delivered | true | 58 (1022) | 942 ms | begin+end+enter | – | in order | whole |
| 2 | 2 | 1024 | 1174 | 3 | delivered | true | 4 (506) | 67 ms | begin+end+enter | – | in order | whole |
| 2 | 3 | 7168 | 7318 | 15 | delivered | true | 10 (1022) | 171 ms | begin+end+enter | – | in order | whole |
| 3 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 58 (1022) | 1000 ms | begin+end+enter | – | in order | whole |
| 3 | 1 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 62 ms | begin+end+enter | – | in order | whole |
| 3 | 2 | 7168 | 7318 | 15 | delivered | true | 10 (1022) | 131 ms | begin+end+enter | – | in order | whole |
| 3 | 3 | 16384 | 16534 | 34 | delivered | true | 20 (1022) | 300 ms | begin+end+enter | – | in order | whole |
| 4 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 3 (681) | 63 ms | begin+end+enter | – | in order | whole |
| 4 | 1 | 7168 | 7318 | 15 | delivered | true | 10 (1022) | 131 ms | begin+end+enter | – | in order | whole |
| 4 | 2 | 16384 | 16533 | 34 | delivered | true | 21 (1022) | 312 ms | begin+end+enter | – | in order | whole |
| 4 | 3 | 49152 | 49302 | 99 | delivered | true | 57 (1022) | 911 ms | begin+end+enter | – | in order | whole |
| 5 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 10 (1022) | 184 ms | begin+end+enter | – | in order | whole |
| 5 | 1 | 16384 | 16534 | 34 | delivered | true | 21 (1022) | 314 ms | begin+end+enter | – | in order | whole |
| 5 | 2 | 49152 | 49302 | 99 | delivered | true | 57 (1022) | 882 ms | begin+end+enter | 1500+500 (p3), 2500+2701 (p5), 9494+500 (p18+494); extra 3701 B | 0…2,4,3,5…18,20,19,21…98 | **DAMAGED** |
| 5 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 59 ms | begin+end+enter | – | in order | whole |
| 6 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 19 (1022) | 302 ms | begin+end+enter | – | in order | whole |
| 6 | 1 | 49152 | 49301 | 99 | delivered | true | 58 (1022) | 882 ms | begin+end+enter | – | in order | whole |
| 6 | 2 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 59 ms | begin+end+enter | – | in order | whole |
| 6 | 3 | 7168 | 7318 | 15 | delivered | true | 9 (1022) | 134 ms | begin+end+enter | – | in order | whole |
| 7 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 58 (1022) | 913 ms | begin+end+enter | – | in order | whole |
| 7 | 1 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 58 ms | begin+end+enter | – | in order | whole |
| 7 | 2 | 7168 | 7318 | 15 | delivered | true | 10 (1022) | 127 ms | begin+end+enter | – | in order | whole |
| 7 | 3 | 16384 | 16534 | 34 | delivered | true | 20 (1022) | 314 ms | begin+end+enter | – | in order | whole |
| 8 | 0 | 1024 | 1174 | 3 | held busy:no-composer-marker | – | 3 (680) | 64 ms | begin+end+enter | – | in order | whole |
| 8 | 1 | 7168 | 7318 | 15 | delivered | true | 8 (1022) | 174 ms | begin+end+enter | – | in order | whole |
| 8 | 2 | 16384 | 16533 | 34 | delivered | true | 21 (1022) | 362 ms | begin+end+enter | – | in order | whole |
| 8 | 3 | 49152 | 49302 | 99 | delivered | true | 58 (1022) | 1042 ms | begin+end+enter | 1500+499 (p3), 9494+500 (p18+494); extra 999 B | 0…2,4,3,5…18,20,19,21…98 | **DAMAGED** |
| 9 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 10 (1022) | 151 ms | begin+end+enter | – | in order | whole |
| 9 | 1 | 16384 | 16534 | 34 | delivered | true | 20 (1022) | 298 ms | begin+end+enter | – | in order | whole |
| 9 | 2 | 49152 | 49302 | 99 | delivered | true | 58 (1022) | 920 ms | begin+end+enter | – | in order | whole |
| 9 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | 60 ms | begin+end+enter | – | in order | whole |
