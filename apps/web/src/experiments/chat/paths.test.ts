import { describe, expect, it } from 'vitest';
import { chatApiPath, towerRoot } from './paths.js';

describe('towerRoot', () => {
  it('is empty for a Tower opened directly', () => {
    expect(towerRoot('/workspace/L3RtcC93cw/')).toBe('');
    expect(towerRoot('/workspace/L3RtcC93cw')).toBe('');
  });
  it('keeps the Codev Cloud prefix', () => {
    expect(towerRoot('/t/codev-trial/workspace/L3RtcC93cw/')).toBe('/t/codev-trial');
  });
  it('is not fooled by a Tower named workspace', () => {
    expect(towerRoot('/t/workspace/workspace/L3RtcC93cw/')).toBe('/t/workspace');
  });
});

describe('chatApiPath', () => {
  it('puts the chat routes under the prefix', () => {
    expect(chatApiPath('/t/codev-trial/workspace/L3RtcC93cw/', 'arch-1', 'stream')).toBe('/t/codev-trial/api/experiments/chat/arch-1/stream');
    expect(chatApiPath('/workspace/L3RtcC93cw/', 'arch 1', 'answer')).toBe('/api/experiments/chat/arch%201/answer');
  });
});
