# D-busy-reader-stall

- terminals: 4
- rounds: 4
- sizes: 1024, 7168, 16384, 49152
- sends: parallel
- busyFirst: 400 ms
- readDelayMs: 5
- stallTower: 0/0 ms (0 cycles)
- stallShellper: 0/0 ms (0 cycles)
- stallReader: 60/20 ms (139 cycles)
- platform: darwin
- node: v26.15.0

**16/16 whole**, 0 damaged.

| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | markers | missing (offset+bytes, piece) | result |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 1024 | 1174 | 3 | held busy:user-text | – | 4 (504) | begin+end+enter | – | whole |
| 0 | 1 | 7168 | 7318 | 15 | delivered | true | 9 (1022) | begin+end+enter | – | whole |
| 0 | 2 | 16384 | 16534 | 34 | delivered | true | 17 (1022) | begin+end+enter | – | whole |
| 0 | 3 | 49152 | 49302 | 99 | delivered | true | 51 (1022) | begin+end+enter | – | whole |
| 1 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 9 (1022) | begin+end+enter | – | whole |
| 1 | 1 | 16384 | 16534 | 34 | delivered | true | 17 (1022) | begin+end+enter | – | whole |
| 1 | 2 | 49152 | 49302 | 99 | delivered | true | 49 (1022) | begin+end+enter | – | whole |
| 1 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | begin+end+enter | – | whole |
| 2 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 19 (1022) | begin+end+enter | – | whole |
| 2 | 1 | 49152 | 49301 | 99 | delivered | true | 49 (1022) | begin+end+enter | – | whole |
| 2 | 2 | 1024 | 1174 | 3 | delivered | true | 3 (680) | begin+end+enter | – | whole |
| 2 | 3 | 7168 | 7318 | 15 | delivered | true | 8 (1022) | begin+end+enter | – | whole |
| 3 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 51 (1022) | begin+end+enter | – | whole |
| 3 | 1 | 1024 | 1174 | 3 | delivered | true | 3 (680) | begin+end+enter | – | whole |
| 3 | 2 | 7168 | 7318 | 15 | delivered | true | 8 (1022) | begin+end+enter | – | whole |
| 3 | 3 | 16384 | 16534 | 34 | delivered | true | 17 (1022) | begin+end+enter | – | whole |
