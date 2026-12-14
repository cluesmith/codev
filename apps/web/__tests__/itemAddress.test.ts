/** Spec 2296: the Tower page's address for an item, read and taken out of the address. */
import { describe, expect, it } from 'vitest';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import { readItemAddress } from '../src/pane/notifications/itemAddress.js';

const PAGE = 'https://cloud.example/t/home/';
const SHOP = encodeWorkspacePath('/w/shop ü');

describe('Spec 2296: readItemAddress', () => {
  it('an item, any id, and the rest of the address as it was', () => {
    const id = 'a b:c"$( )&d';
    const address = `${PAGE}?pane=tabs&workspace=${SHOP}&item=${encodeURIComponent(id)}#x`;
    expect(readItemAddress(address)).toEqual({ href: `${PAGE}?pane=tabs#x`, item: { workspace: '/w/shop ü', item: id } });
    expect(readItemAddress(`${PAGE}?workspace=${SHOP}&item=main-1`)!.href).toBe(PAGE);
  });

  it('an address that names none is left alone', () => {
    for (const href of [PAGE, `${PAGE}?pane=manager`, `${PAGE}#item=main-1`]) expect(readItemAddress(href)).toBeNull();
  });

  it.each([
    ['no item', `workspace=${SHOP}`],
    ['no workspace', 'item=main-1'],
    ['an empty item', `workspace=${SHOP}&item=`],
    ['an empty workspace', 'workspace=&item=main-1'],
    ['a path that is not encoded', 'workspace=/w/shop&item=main-1'],
    ['bytes that are no text', 'workspace=_w&item=main-1'],
    ['two items', `workspace=${SHOP}&item=main-1&item=main-2`],
    ['two workspaces', `workspace=${SHOP}&workspace=${SHOP}&item=main-1`],
  ])('%s: taken out, and opens nothing', (_name, query) => {
    expect(readItemAddress(`${PAGE}?${query}&pane=tabs`)).toEqual({ href: `${PAGE}?pane=tabs`, item: null });
  });
});
