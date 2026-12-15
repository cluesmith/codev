/**
 * Spec 2136, phase 5: what the view remembers per device (R2.5, R5.13; Issue #2258's "Also show"), and
 * the defaults that stay in force when storage is unavailable or throws.
 */

import { describe, expect, it } from 'vitest';
import {
  STORAGE_PREFIX,
  pagePlace,
  readAlsoShow,
  readFoldPosition,
  readTabMode,
  tabKey,
  writeAlsoShow,
  writeFoldPosition,
  workspacePlace,
  writeTabMode,
  type ViewStorage,
} from '../../src/conversation/storage';
import { SHOW_NONE } from '../../src/conversation/model/alsoShow';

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
  it('shows none of the four kinds, takes the Default position and opens the terminal', () => {
    const storage = memory();
    expect(readAlsoShow(storage)).toEqual(SHOW_NONE);
    expect(readFoldPosition(storage)).toBe('default');
    // Issue #2226: only flipping a tab shows its conversation.
    expect(readTabMode('/t/mbp', 'codev', 'architect', storage)).toBe('terminal');
  });
});

describe('remembering', () => {
  it('stores each value under its key and reads it back', () => {
    const storage = memory();
    expect(writeAlsoShow('tools', true, storage)).toBe(true);
    expect(writeAlsoShow('compaction', false, storage)).toBe(true);
    expect(writeFoldPosition('collapsed', storage)).toBe(true);
    expect(writeTabMode('/t/mbp', 'codev', 'builder-1', 'conversation', storage)).toBe(true);
    expect(storage.values).toEqual(new Map([
      [`${STORAGE_PREFIX}show.tools`, 'true'],
      [`${STORAGE_PREFIX}show.compaction`, 'false'],
      [`${STORAGE_PREFIX}fold`, 'collapsed'],
      [`${STORAGE_PREFIX}tab:/t/mbp|codev|builder-1`, 'conversation'],
    ]));
    expect(readAlsoShow(storage)).toEqual({ ...SHOW_NONE, tools: true });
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
    storage.values.set(`${STORAGE_PREFIX}show.thinking`, 'yes');
    storage.values.set(`${STORAGE_PREFIX}hideMessages`, 'yes');
    storage.values.set(`${STORAGE_PREFIX}${tabKey('', 'w', 't')}`, 'both');
    expect(readFoldPosition(storage)).toBe('default');
    expect(readAlsoShow(storage)).toEqual(SHOW_NONE);
    expect(readTabMode('', 'w', 't', storage)).toBe('terminal');
  });
});

describe('Hide messages, stored before "Also show" (Issue #2258)', () => {
  it('keeps the choice a device made: on, messages stay hidden; off, they stay shown; the other three take the defaults', () => {
    for (const [stored, messages] of [['true', false], ['false', true]] as const) {
      const storage = memory();
      storage.values.set(`${STORAGE_PREFIX}hideMessages`, stored);
      expect(readAlsoShow(storage), stored).toEqual({ ...SHOW_NONE, messages });
    }
  });

  it('gives way to Messages between agents once that is chosen', () => {
    const storage = memory();
    storage.values.set(`${STORAGE_PREFIX}hideMessages`, 'false');
    expect(writeAlsoShow('messages', false, storage)).toBe(true);
    expect(readAlsoShow(storage).messages).toBe(false);
    storage.values.set(`${STORAGE_PREFIX}hideMessages`, 'true');
    writeAlsoShow('messages', true, storage);
    expect(readAlsoShow(storage).messages).toBe(true);
  });
});

describe('storage that throws or is missing', () => {
  it('reads the defaults, and says nothing was stored', () => {
    for (const storage of [throwing, null]) {
      expect(readAlsoShow(storage)).toEqual(SHOW_NONE);
      expect(readFoldPosition(storage)).toBe('default');
      expect(readTabMode('/t/x', 'w', 'architect', storage)).toBe('terminal');
      expect(writeAlsoShow('tools', true, storage)).toBe(false);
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
      expect(readAlsoShow()).toEqual(SHOW_NONE);
      expect(writeAlsoShow('tools', true)).toBe(false);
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

  it("a workspace's place is the same from its own page and from Tower's landing page (Spec 2294)", () => {
    const at = (page: string, base?: string) => {
      window.history.replaceState(null, '', page);
      return workspacePlace(base);
    };
    for (const tower of ['', '/t/mbp']) {
      const own = at(`${tower}/workspace/L1VzZXJz/`);
      expect(own).toEqual({ towerPath: tower, workspace: 'L1VzZXJz' });
      expect(at(`${tower}/`, './workspace/L1VzZXJz/')).toEqual(own);
      expect(at(`${tower}/index.html`, './workspace/L1VzZXJz/')).toEqual(own);
    }
    window.history.replaceState(null, '', '/');
  });

  it('a page with no workspace segment is all Tower path', () => {
    expect(pagePlace('/playwright/fixture/conversation-pane.html')).toEqual({ towerPath: '/playwright/fixture', workspace: '' });
    expect(pagePlace('/')).toEqual({ towerPath: '', workspace: '' });
  });
});
