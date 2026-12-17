# E-busy-all-stalls

- terminals: 4
- rounds: 4
- sizes: 1024, 7168, 16384, 49152
- sends: parallel
- busyFirst: 400 ms
- readDelayMs: 5
- stallTower: 60/20 ms (143 cycles)
- stallShellper: 45/15 ms (186 cycles)
- stallReader: 30/30 ms (186 cycles)
- platform: darwin
- node: v26.15.0

**15/16 whole**, 1 damaged.

| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | markers | missing (offset+bytes, piece) | result |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 1024 | 1174 | 3 | held busy:user-text | – | 3 (682) | begin+end+enter | – | whole |
| 0 | 1 | 7168 | 7318 | 15 | delivered | true | 10 (1022) | begin+end+enter | – | whole |
| 0 | 2 | 16384 | 16534 | 34 | delivered | true | 20 (1022) | begin+end+enter | – | whole |
| 0 | 3 | 49152 | 49302 | 99 | delivered | true | 57 (1022) | begin+end+enter | – | whole |
| 1 | 0 | 7168 | 7318 | 15 | held busy:no-composer-marker | – | 10 (1022) | begin+end+enter | 4500+500 (p9); extra 500 B | **DAMAGED** |
| 1 | 1 | 16384 | 16534 | 34 | delivered | true | 20 (1022) | begin+end+enter | – | whole |
| 1 | 2 | 49152 | 49302 | 99 | delivered | true | 57 (1022) | begin+end+enter | – | whole |
| 1 | 3 | 1024 | 1174 | 3 | delivered | true | 3 (680) | begin+end+enter | – | whole |
| 2 | 0 | 16384 | 16534 | 34 | held busy:no-composer-marker | – | 22 (1022) | begin+end+enter | – | whole |
| 2 | 1 | 49152 | 49301 | 99 | delivered | true | 58 (1022) | begin+end+enter | – | whole |
| 2 | 2 | 1024 | 1174 | 3 | delivered | true | 3 (680) | begin+end+enter | – | whole |
| 2 | 3 | 7168 | 7318 | 15 | delivered | true | 10 (1022) | begin+end+enter | – | whole |
| 3 | 0 | 49152 | 49302 | 99 | held busy:no-composer-marker | – | 58 (1022) | begin+end+enter | – | whole |
| 3 | 1 | 1024 | 1174 | 3 | delivered | true | 3 (680) | begin+end+enter | – | whole |
| 3 | 2 | 7168 | 7318 | 15 | delivered | true | 9 (1022) | begin+end+enter | – | whole |
| 3 | 3 | 16384 | 16534 | 34 | delivered | true | 20 (1022) | begin+end+enter | – | whole |
