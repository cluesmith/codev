/**
 * Spec 2296: the line at the foot of the Tower page's Attention tab: whether notifications show in this
 * browser, the one button that turns them on or off, and what stands in the way when something does.
 */

import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { NotificationsManagerState } from '@cluesmith/codev-types';
import type { NotificationsHere, PageNotifications } from './pageNotifications.js';

/** `afx notify` names the button by these words. */
export const TURN_ON_LABEL = 'Turn on notifications in this browser';

const HERE: Record<Exclude<NotificationsHere, 'unread' | 'off'>, string> = {
  on: 'Notifications show in this browser while this page is open in a tab.',
  blocked: 'This browser blocks notifications for this page. Its site settings can allow them.',
  'cannot-show': 'This browser cannot show notifications from a page. What you missed shows here when you open it.',
  'not-secure': 'Browsers allow notifications only on https, or on the computer Tower runs on.',
};

const JUST_TURNED_ON = "You should have just seen one. If not, this computer's settings hide this browser's notifications.";

const IN_THE_WAY: Record<Exclude<NotificationsManagerState, 'listening'>, string> = {
  'not-listening': 'The Machine Manager is not listening now, so it is not choosing any.',
  off: 'The Machine Manager is off on this Tower, so none are sent.',
  'not-told': "The Machine Manager is not told of changes (attentionChanges is off in this Tower's configuration).",
};

export function NotifyLine({ notifications }: { notifications: PageNotifications }) {
  const { here, manager, justTurnedOn, busy, error } = useSyncExternalStore(notifications.subscribe, notifications.get);
  const pressed = useRef(false);
  const words = useRef<HTMLParagraphElement>(null);
  const button = here === 'on' || here === 'off';

  // A press that took the button away leaves the focus on what it led to.
  useEffect(() => {
    if (pressed.current && !button && document.activeElement === document.body) words.current?.focus();
    pressed.current = false;
  }, [here, button]);

  if (here === 'unread' && error === null) return null;

  const press = () => {
    pressed.current = true;
    // The browser asks for permission only from within the press.
    void (here === 'on' ? notifications.turnOff() : notifications.turnOn());
  };

  return (
    <section className="codev-notify" aria-label="Notifications in this browser">
      <div className="codev-notify__line">
        {here !== 'unread' && here !== 'off' && <p ref={words} tabIndex={-1} className="codev-notify__words">{HERE[here]}</p>}
        {button && (
          <button key="switch" type="button" className="codev-notify__button" aria-disabled={busy} onClick={press}>
            {here === 'on' ? 'Turn off' : TURN_ON_LABEL}
          </button>
        )}
      </div>
      <div role="status">
        {justTurnedOn && <p className="codev-notify__note">{JUST_TURNED_ON}</p>}
        {here === 'on' && manager !== null && manager !== 'listening' && <p className="codev-notify__note codev-notify__note--in-the-way">{IN_THE_WAY[manager]}</p>}
        {error !== null && <p className="codev-notify__note codev-notify__note--error">{error}</p>}
      </div>
    </section>
  );
}
