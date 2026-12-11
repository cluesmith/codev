/**
 * Spec 2136, phase 5: what the view remembers per device (R2.5, R5.3, R5.13), and the defaults that
 * stay in force when storage is unavailable or throws.
 */

import { describe, expect, it } from 'vitest';
import {
  STORAGE_PREFIX,
  pagePlace,
  readFoldPosition,
  readHideMessages,
  readTabMode,
  tabKey,
  writeFoldPosition,
  writeHideMessages,
  writeTabMode,
  type ViewStorage,
} from '../../src/conversation/storage';

function memory(): ViewStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

const throwing: ViewStorage = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
};

describe('defaults with nothing stored', () => {
  it('shows messages, takes the Default position and opens the conversation', () => {
    const storage = memory();
    expect(readHideMessages(storage)).toBe(false);
    expect(readFoldPosition(storage)).toBe('default');
    // Issue #2226: only flipping a tab shows its conversation.
    expect(readTabMode('/t/mbp', 'codev', 'architect', storage)).toBe('terminal');
  });
});

describe('remembering', () => {
  it('stores each value under its key and reads it back', () => {
    const storage = memory();
    expect(writeHideMessages(true, storage)).toBe(true);
    expect(writeFoldPosition('collapsed', storage)).toBe(true);
    expect(writeTabMode('/t/mbp', 'codev', 'builder-1', 'conversation', storage)).toBe(true);
    expect(storage.values).toEqual(new Map([
      [`${STORAGE_PREFIX}hideMessages`, 'true'],
      [`${STORAGE_PREFIX}fold`, 'collapsed'],
      [`${STORAGE_PREFIX}tab:/t/mbp|codev|builder-1`, 'conversation'],
    ]));
    expect(readHideMessages(storage)).toBe(true);
    expect(readFoldPosition(storage)).toBe('collapsed');
    expect(readTabMode('/t/mbp', 'codev', 'builder-1', storage)).toBe('conversation');
  });

  it('keeps two Tower paths\' tabs apart', () => {
    const storage = memory();
    writeTabMode('/t/one', 'codev', 'architect', 'conversation', storage);
    expect(readTabMode('/t/two', 'codev', 'architect', storage)).toBe('terminal');
    expect(tabKey('/t/one', 'codev', 'architect')).not.toBe(tabKey('/t/two', 'codev', 'architect'));
  });

  it('reads a value it does not know as the default', () => {
    const storage = memory();
    storage.values.set(`${STORAGE_PREFIX}fold`, 'sideways');
    storage.values.set(`${STORAGE_PREFIX}hideMessages`, 'yes');
    storage.values.set(`${STORAGE_PREFIX}${tabKey('', 'w', 't')}`, 'both');
    expect(readFoldPosition(storage)).toBe('default');
    expect(readHideMessages(storage)).toBe(false);
    expect(readTabMode('', 'w', 't', storage)).toBe('terminal');
  });
});

describe('storage that throws or is missing', () => {
  it('reads the defaults, and says nothing was stored', () => {
    for (const storage of [throwing, null]) {
      expect(readHideMessages(storage)).toBe(false);
      expect(readFoldPosition(storage)).toBe('default');
      expect(readTabMode('/t/x', 'w', 'architect', storage)).toBe('terminal');
      expect(writeHideMessages(true, storage)).toBe(false);
      expect(writeFoldPosition('expanded', storage)).toBe(false);
      expect(writeTabMode('/t/x', 'w', 'architect', 'conversation', storage)).toBe(false);
    }
  });

  it('uses the page\'s own storage when none is given', () => {
    // jsdom here has no localStorage of its own; install one the way the dashboard's tests do.
    const page = memory();
    const previous = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { value: page, configurable: true, writable: true });
    try {
      expect(writeFoldPosition('expanded')).toBe(true);
      expect(readFoldPosition()).toBe('expanded');
      expect(page.values.get(`${STORAGE_PREFIX}fold`)).toBe('expanded');
    } finally {
      if (previous === undefined) Reflect.deleteProperty(window, 'localStorage');
      else Object.defineProperty(window, 'localStorage', previous);
    }
  });

  it('reads the defaults when the page will not give its storage at all', () => {
    const previous = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(readHideMessages()).toBe(false);
      expect(writeHideMessages(true)).toBe(false);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(window, 'localStorage');
      else Object.defineProperty(window, 'localStorage', previous);
    }
  });
});

describe('the page\'s place, the per-tab key\'s first parts (R2.5)', () => {
  it('is the path up to the workspace segment, and that segment', () => {
    expect(pagePlace('/workspace/L1VzZXJz/')).toEqual({ towerPath: '', workspace: 'L1VzZXJz' });
    expect(pagePlace('/workspace/L1VzZXJz')).toEqual({ towerPath: '', workspace: 'L1VzZXJz' });
    expect(pagePlace('/t/mbp/workspace/L1VzZXJz/')).toEqual({ towerPath: '/t/mbp', workspace: 'L1VzZXJz' });
    expect(pagePlace('/t/mbp/workspace/L1VzZXJz/index.html')).toEqual({ towerPath: '/t/mbp', workspace: 'L1VzZXJz' });
  });

  it('two Towers under one Codev Cloud origin never share a key', () => {
    const one = pagePlace('/t/one/workspace/w/');
    const two = pagePlace('/t/two/workspace/w/');
    expect(tabKey(one.towerPath, one.workspace, 'architect')).not.toBe(tabKey(two.towerPath, two.workspace, 'architect'));
  });

  it('a page with no workspace segment is all Tower path', () => {
    expect(pagePlace('/playwright/fixture/conversation-pane.html')).toEqual({ towerPath: '/playwright/fixture', workspace: '' });
    expect(pagePlace('/')).toEqual({ towerPath: '', workspace: '' });
  });
});
