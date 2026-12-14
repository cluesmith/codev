/**
 * Spec 2296: the page's own message, at the corner where its short messages appear: what waited for a browser
 * that does not show notifications itself. The latest three, a line each, then how many more. It stays until
 * it is closed; pressing a line opens its item. It never takes the focus.
 */

import { useEffect, useRef, useSyncExternalStore, type FocusEvent, type KeyboardEvent } from 'react';
import { MOST_SHOWN_APART, targetOf, type PageNotifications, type WaitedNotification } from './pageNotifications.js';

function Line({ one, onOpen }: { one: WaitedNotification; onOpen: () => void }) {
  const { title, text } = one.notification;
  const words = (
    <>
      <span className="codev-waited__title">{title}</span>{' '}
      <span className="codev-waited__text">{text}</span>
    </>
  );
  // One about no item leads nowhere but to this page.
  return (
    <li>
      {targetOf(one.notification).to === 'item'
        ? <button type="button" className="codev-waited__line codev-waited__line--opens" onClick={onOpen}>{words}</button>
        : <p className="codev-waited__line">{words}</p>}
    </li>
  );
}

export function WaitedMessage({ notifications }: { notifications: PageNotifications }) {
  const { waited } = useSyncExternalStore(notifications.subscribe, notifications.get);
  const section = useRef<HTMLElement>(null);
  /** What had the focus before it came here, which gets it back on closing. */
  const before = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (waited.length > 0) notifications.waitedShown(waited);
  }, [notifications, waited]);

  const onFocus = (event: FocusEvent) => {
    const from = event.relatedTarget;
    if (from instanceof HTMLElement && !section.current?.contains(from)) before.current = from;
  };
  const close = () => {
    const held = section.current?.contains(document.activeElement);
    notifications.closeWaited();
    if (held && before.current?.isConnected) before.current.focus();
    before.current = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    close();
  };

  const latest = waited.slice(-MOST_SHOWN_APART).reverse();
  const more = waited.length - latest.length;
  return (
    <div aria-live="polite">
      {waited.length > 0 && (
        <section ref={section} className="codev-waited" aria-label="What you missed" onFocus={onFocus} onKeyDown={onKeyDown}>
          <ul className="codev-waited__lines">
            {latest.map((one) => <Line key={one.notification.id} one={one} onOpen={() => notifications.openWaited(one)} />)}
          </ul>
          <div className="codev-waited__foot">
            {more > 0 && <span>and {more} more</span>}
            <button type="button" className="codev-waited__close" onClick={close}>Close</button>
          </div>
        </section>
      )}
    </div>
  );
}
