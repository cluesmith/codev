/**
 * The conversation view's box (Spec 2136 R8.1, R8.2, R8.8, R8.9; Spec 2141 C5, D1, details 1–3; plan
 * phase 5): type a line and press Send or Enter, whether or not the agent is working.
 *
 * - **One row that never changes with the agent's state** (D1): the box, growing to six rows and then
 *   scrolling; **Send** (C5); and **Stop**, always drawn, enabled only while the agent works, or while
 *   this page's own line with images is sending. Both are compact icon buttons (`StopButton.tsx`), so on
 *   a phone the box takes the rest of the row. Notices and the paste note sit above the row, so the row
 *   keeps its place.
 * - **Stop** (R7.2, C3; plan phase 6), and Esc in an empty box: a `key` frame, `escape`. Stop is then
 *   stopping, taking no press, until the agent's state changes or `STOP_WATCH_MS` passes; a refusal
 *   ends that at once and says why (detail 5). If Claude Code then hands a prompt back to its own box
 *   (R7.3), the page's line comes back to this box (or the history), and the notice says Claude Code's
 *   input box holds it, with **Clear it** (`clear-composer`, the person's own action) and **Open
 *   terminal**. Until that box is empty, lines are refused (`composer-busy`), with Clear it too. Codex
 *   hands nothing back (Spec 2414, R5.5): a Codex line stopped before Codex recorded it comes back from
 *   the page's own copy when the view finds it so (`stoppedBack`, R5.4), as a line Tower did not write does.
 *   While this page's own line with images is sending, whatever the agent's state, Stop cancels that line
 *   instead (Spec 2337 R4.8): it comes back with its images, the notice saying so, and stopping ends with
 *   the key's answer.
 * - **Press Enter in the terminal** (R8.11, C4), offered on a line the program has not taken: the list
 *   calls `pressEnter` on this box's handle, and the notice says what became of it.
 * - **Keys** as `keys.ts` decides them: Enter sends, Shift+Enter is a new line, Enter on an empty box
 *   does nothing, a key that is part of an IME composition is the browser's.
 * - **Sending.** The box clears at once and the line is the view's to draw (D3). A line Tower does not
 *   write, or one whose fate the page cannot know (the connection dropped), comes back: into the box if
 *   it is empty, else as the newest history entry, with a notice saying why (R8.8, detail 1). Nothing
 *   is ever sent again by itself.
 * - **Not connected** (R8.9, detail 2): Send keeps the text, says so, and asks for a fresh connection;
 *   so do the page becoming visible again and the device coming back online. Sending nothing by itself.
 * - **Focus** (R8.1): a tab opened in Conversation mode on a device whose primary pointer is fine puts
 *   focus in the box, unless the focus is on a control of the tab's own (its switch, Issue #2226); on a
 *   touch device it does not (it would raise the keyboard on every tab switch).
 * - **History and draft** (R8.3, R8.4; plan phase 8), kept on the device by `history.ts`: Up and Down
 *   walk the lines sent, ending at the draft; Esc goes back to the draft. The draft is saved at each
 *   change typed (this tab's record alone), after any change (debounced, sweeping every tab's record),
 *   and when the page goes away, and is in the box when the tab opens again (Issue #2256).
 *   Storage that fails says so once ("This browser is not keeping your typing history").
 * - **What stays in the terminal** (R10.1, R10.2): `/` or `@` as the box's first character shows one
 *   line saying their menus open in the terminal, with Open terminal; a bare command that opens a menu
 *   (the program's `menuCommand`: Claude Code's `CLAUDE_MENU_COMMANDS`) is not sent, and the notice
 *   offers Open terminal. With arguments it is sent. Codex has no such list: its `/` lines go as written
 *   (Spec 2414, R3.4), and what one opens in its terminal refuses the next line as `not-ready`.
 * - **The program's words** (Spec 2414, R2.2): every notice names the tab's program (`ProgramContext`),
 *   and the program's own rules decide the pasted note and which draft stays here.
 *
 * - **One draft with the terminal** (Issue #2260, `drafts.ts`): the draft lives where the person is.
 *   Entering the view (shown, visible again, focus in the box, a line refused because the program's box
 *   holds text) takes the terminal's draft into an empty box and empties the program's; flipping to this
 *   agent's terminal (its switch, Open terminal) puts the box's draft into the program's empty box and
 *   this box shows it gone there. Never on the page going hidden or away: a draft left here stays here.
 *   Only the person's own act on this page takes: a connection coming back alone (a Tower restart, a
 *   blip) takes nothing, since another device may be in their hand; an entering made while not
 *   connected is taken once connected, on a page with focus. Two pages on the view: the first to take
 *   holds the draft. Both holding text that differs: one notice, Use the terminal's or Keep this one.
 *
 * - **Images** (Spec 2337 R3, R5; `attachments.ts`): pasted into the box, dropped on it, or picked with
 *   the attach button, first in the row. Each is checked on the device and uploaded at once through the
 *   terminal view's route, drawn above the text with Remove (and Try again when it failed). Send sends the
 *   text and the uploaded images as one line; a line may be images alone. A line that comes back brings
 *   its images back into the box, after those it holds. Images live in the page's memory only: never in
 *   the history or the saved draft, and a draft with images attached stays here (R5.8). The button is
 *   enabled only while this connection's Tower takes images (R3.8). Each image's object URL is revoked
 *   when it leaves the box, or the box the page; a sent image's is the view's to revoke (`attachments.ts`).
 *
 * Text is 16 px: Safari zooms the page into a smaller box. `enterkeyhint="send"` labels the phone's
 * return key.
 */

import {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { LINE_IMAGES_MAX, STOP_WATCH_MS, cleanLine, lineIsCommand } from '@cluesmith/codev-types';
import { uploadPasteImage } from '../../lib/api.js';
import { ProgramContext } from '../program.js';
import {
  NO_PATH_REASON,
  addFiles,
  commandImagesText,
  droppedImages,
  imagesBlock,
  imagesBlockText,
  imagesUnavailable,
  imagesUnavailableNotice,
  kindOf,
  lineImages,
  markFailed,
  markUploaded,
  markUploading,
  nameOf,
  pastedImages,
  returnImages,
  tooManyText,
  uploadFailure,
  whatHeld,
  type Attachment,
} from './attachments.js';
import { AttachButton, Attachments } from './AttachmentStrip.js';
import { IMAGES_STAY, pastedStays, putEffect, takeEffect, toHistoryText, type TakeEffect, type TakeWhy } from './drafts.js';
import type { TypingHistory } from './history.js';
import { InputNotice } from './InputNotice.js';
import { boxKeyAction, caretLines } from './keys.js';
import { imageCount, type DraftRequest, type HandBack, type LineChannel, type LineChannelSnapshot, type LineImage, type PageLine } from './lineChannel.js';
import { cameBack, handBackNotice, keyNotice, refusedNotice, returnedNotice, type BoxNotice, type ReturnedTo, type ReturnedWhat } from './notices.js';
import { SendButton, StopButton } from './StopButton.js';

/** The rows the box grows to before it scrolls (R8.1). */
export const BOX_MAX_ROWS = 6;

/** How long the box's text must stand still before it is saved as the draft (R8.3). */
export const DRAFT_SAVE_MS = 400;

/** R8.3: what the box says, once, when storage fails. */
export const NOT_KEEPING_TEXT = 'This browser is not keeping your typing history.';

/** R10.1: the line under `/` or `@` as the box's first character. */
export const MENU_HINT_TEXT = 'Menus for / and @ open in the terminal. A command or path typed in full works here.';

/** R10.2: a bare command that opens a menu is not sent. */
const MENU_NOTICE: BoxNotice = { text: 'This opens a menu in the terminal.', openTerminal: true };

/** Which typing history a clear action empties (R8.4): this tab's, or every tab's on this device. */
export type ClearScope = 'tab' | 'all';

/**
 * What the view asks of the box: Press Enter for a line the program has not taken (R8.11), the menu's
 * clear actions (R8.4), which also empty the box's draft and history walk, and a line back whose turn was
 * stopped before the program recorded it (Spec 2414, R5.4).
 */
export interface InputBoxHandle {
  pressEnter(): void;
  clearTyping(scope: ClearScope): void;
  stoppedBack(line: PageLine): void;
}

export interface InputBoxProps {
  channel: LineChannel;
  lines: LineChannelSnapshot;
  /** The agent is working: Stop is enabled, and Esc in an empty box stops it. */
  working: boolean;
  /** The tab is in view, in Conversation mode. */
  shown: boolean;
  /** The tab is in view, showing this agent's terminal: leaving the view for it puts the draft there. */
  terminalShown: boolean;
  /**
   * A line was sent, under the channel's key: the view draws it as the person's prompt (D3), and its
   * images' object URLs are the view's from here.
   */
  onSent(key: number): void;
  /** The keys of lines the record has shown: a notice about them goes (detail 1). */
  seen: ReadonlySet<number>;
  openTerminal(): void;
  /** This tab's history and draft (R8.3). */
  history: TypingHistory;
  /** Issue #2401: the routes its images upload to (`uploadPasteImage`'s `base`); by default the page's own. */
  uploadBase?: string;
  ref?: Ref<InputBoxHandle>;
}

interface ShownNotice extends BoxNotice {
  /** The lines it is about whose fate is not known: it goes when the record shows them all. */
  unknownKeys: number[];
}

/** Attached images are numbered on the page, not per box: a box mounted again tells them apart too. */
let nextAttachmentId = 1;

/** What came back with a line: its text, its files, or both. */
function returnedWhat(text: string, images: readonly LineImage[] | undefined): ReturnedWhat {
  if (images === undefined || images.length === 0) return 'text';
  return text.trim() === '' ? 'images' : 'text-and-images';
}

/**
 * The name an attachment is uploaded with (Issue #2460): a document's own, which Tower checks a text file
 * by and keeps it under; none for an image, uploaded exactly as before, by its bytes alone.
 */
function uploadName(item: Pick<Attachment, 'kind' | 'name'>): string | undefined {
  return item.kind === 'document' ? item.name : undefined;
}

/** An unguessable name for a take: `crypto.getRandomValues` works on a page served over plain HTTP too. */
function draftToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function InputBox({ channel, lines, working, shown, terminalShown, onSent, seen, openTerminal, history, uploadBase, ref }: InputBoxProps) {
  // The tab's program: its name in every notice, and its own rules for pastes, drafts and commands.
  const program = useContext(ProgramContext);
  const name = program.harness.name;
  // The tab's draft, when it is opened again (R8.3).
  const [value, setValueState] = useState(() => history.draft());
  const [notice, setNotice] = useState<ShownNotice | null>(null);
  /** Storage failed: the box works from memory, and says so (once: `TypingHistory` tells it once). */
  const [notKeeping, setNotKeeping] = useState(false);
  const [stopping, setStopping] = useState(false);
  /** Clear it or Press Enter is in flight: the notice's buttons take no press. */
  const [pressing, setPressing] = useState(false);
  const stoppingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** False once unmounted: a key's late answer changes nothing. */
  const live = useRef(true);
  const box = useRef<HTMLTextAreaElement>(null);
  // Read by handlers and effects between renders.
  const valueNow = useRef(value);
  /** The entries being walked, read when the walk began (two windows may add to them meanwhile). */
  const walked = useRef<string[]>([]);
  /** The entry of `walked` in the box, or null for the draft. */
  const walk = useRef<number | null>(null);
  /** The draft, while an entry of the history is in the box. */
  const draft = useRef('');
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handled = useRef(new Set<number>());
  /** A draft is being taken or put: one at a time. */
  const moving = useRef(false);
  /** The draft this box last put into the program's box: a take counts it as the box's own (Issue #2260). */
  const lastPut = useRef<string | null>(null);
  /** Flipped to the terminal while a take was in flight: put once it is answered. */
  const putAfter = useRef(false);
  const putNow = useRef<() => void>(() => {});
  /** Entered the view while a put was in flight: take once it is answered. */
  const takeAfter = useRef(false);
  /** Entered the view while not connected: taken when the connection is ready, if the page has focus. */
  const enterPending = useRef(false);
  const enterNow = useRef<() => void>(() => {});
  const readinessNow = useRef(lines.readiness);
  readinessNow.current = lines.readiness;
  const shownNow = useRef(shown);
  shownNow.current = shown;
  /** A take whose answer was lost: claimed back from Tower by its token once connected. */
  const unclaimed = useRef<{ token: string; own: string; why: TakeWhy; discard?: string } | null>(null);
  const claimNow = useRef<() => void>(() => {});
  /** The images in the box (Spec 2337 R3), in the order attached. */
  const [attachments, setAttachmentsState] = useState<readonly Attachment[]>([]);
  const attachmentsNow = useRef<readonly Attachment[]>([]);
  /** Each image's upload under way, by the image's id: removing the image abandons it. */
  const uploads = useRef(new Map<number, AbortController>());
  /** Whether images may be attached now (R3.8), read by the paste and drop handlers. */
  const unavailable = imagesUnavailable(lines.images);
  const unavailableNow = useRef(unavailable);
  unavailableNow.current = unavailable;

  const setValue = useCallback((next: string) => {
    valueNow.current = next;
    setValueState(next);
  }, []);

  const changeAttachments = useCallback((change: (current: readonly Attachment[]) => readonly Attachment[]) => {
    const next = change(attachmentsNow.current);
    attachmentsNow.current = next;
    setAttachmentsState(next);
  }, []);

  /**
   * Upload attachment `id` (R3.6): ready with Tower's path, or failed with why. An upload whose attachment
   * was removed, or tried again, meanwhile changes nothing. No timer of the page's own ends it.
   */
  const upload = useCallback((id: number, file: Blob, name: string | undefined) => {
    const controller = new AbortController();
    uploads.current.get(id)?.abort();
    uploads.current.set(id, controller);
    const settle = (change: (current: readonly Attachment[]) => readonly Attachment[]) => {
      if (uploads.current.get(id) !== controller) return;
      uploads.current.delete(id);
      if (live.current) changeAttachments(change);
    };
    uploadPasteImage(file, controller.signal, uploadBase, name).then(
      (answer: { path?: unknown }) => {
        const path = answer?.path;
        settle(current => (typeof path === 'string' && path !== '' ? markUploaded(current, id, path) : markFailed(current, id, NO_PATH_REASON)));
      },
      (err: unknown) => settle(current => markFailed(current, id, uploadFailure(err))),
    );
  }, [changeAttachments, uploadBase]);

  /** A line into the history: kept on the device unless R8.4 forbids it, walked in memory either way. */
  const remember = useCallback((text: string) => {
    if (history.add(text) && live.current) setNotKeeping(true);
  }, [history]);

  useEffect(() => history.attach(), [history]);

  /**
   * Save the draft now: the box's text, or the draft set aside while walking the history. `alone`: write
   * this tab's record alone, without sweeping the others (Issue #2256).
   */
  const saveDraft = useCallback((alone = false) => {
    if (draftTimer.current !== null) clearTimeout(draftTimer.current);
    draftTimer.current = null;
    const text = walk.current === null ? valueNow.current : draft.current;
    if (history.saveDraft(text, alone) && live.current) setNotKeeping(true);
  }, [history]);

  // Issue #2256: Firefox, on a reload, mostly drops what `pagehide` writes to storage, without an error
  // (SC2.2 lost the draft 20 times in 20, though the handler ran with the box's text). So each change the
  // person types is saved at once, this tab's record alone (at most 64 KiB); the debounced save, after
  // any change, sweeps the others too; and the page going away still tries.
  const typed = useCallback((text: string) => {
    valueNow.current = text;
    setValueState(text);
    saveDraft(true);
  }, [saveDraft]);
  useEffect(() => {
    if (draftTimer.current !== null) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => saveDraft(), DRAFT_SAVE_MS);
  }, [value, saveDraft]);
  useEffect(() => {
    const flush = () => {
      if (draftTimer.current !== null) saveDraft(true);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [saveDraft]);

  useEffect(() => {
    live.current = true;
    const running = uploads.current;
    return () => {
      live.current = false;
      if (stoppingTimer.current !== null) clearTimeout(stoppingTimer.current);
      // The box's images leave the page with it: their uploads end, and their object URLs go.
      for (const controller of running.values()) controller.abort();
      running.clear();
      for (const item of attachmentsNow.current) URL.revokeObjectURL(item.preview);
      attachmentsNow.current = [];
    };
  }, []);

  /**
   * Images attached by a paste, a drop or the picker (R3.1–R3.5, R3.8): checked, attached up to the
   * limit, and each uploaded at once. The notice says what was not attached, and why.
   */
  const attach = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    if (unavailableNow.current !== null) {
      setNotice({ text: imagesUnavailableNotice(unavailableNow.current), openTerminal: false, unknownKeys: [] });
      return;
    }
    const plan = addFiles(attachmentsNow.current, files);
    if (plan.notice !== null) setNotice({ text: plan.notice, openTerminal: false, unknownKeys: [] });
    if (plan.attach.length === 0) return;
    const added = plan.attach.map((file): Attachment => ({
      id: nextAttachmentId++,
      file,
      name: nameOf(file),
      preview: URL.createObjectURL(file),
      state: 'uploading',
      kind: kindOf(file),
    }));
    changeAttachments(current => [...current, ...added]);
    for (const item of added) upload(item.id, item.file, uploadName(item));
  }, [changeAttachments, upload]);

  /** Remove an image (R3.6, R3.9): in any state; one uploading has its request abandoned. */
  const removeImage = useCallback((id: number) => {
    const item = attachmentsNow.current.find(candidate => candidate.id === id);
    if (item === undefined) return;
    uploads.current.get(id)?.abort();
    uploads.current.delete(id);
    changeAttachments(current => current.filter(candidate => candidate.id !== id));
    URL.revokeObjectURL(item.preview);
  }, [changeAttachments]);

  /** Try again on an image not uploaded: the page's copy, uploaded again (R3.6, R5.4). */
  const retryImage = useCallback((id: number) => {
    const item = attachmentsNow.current.find(candidate => candidate.id === id);
    if (item === undefined || item.state !== 'failed') return;
    changeAttachments(current => markUploading(current, id));
    upload(id, item.file, uploadName(item));
  }, [changeAttachments, upload]);

  /**
   * A line's images back into the box (R5.3, R5.4, R5.6), after those it holds, each with an object URL
   * of its own: the line's are the view's, which may still draw them (`attachments.ts`).
   */
  const bringBack = useCallback((images: readonly LineImage[] | undefined, missing: readonly number[]) => {
    if (images === undefined || images.length === 0) return;
    changeAttachments(current => returnImages(current, images, missing, image => ({ id: nextAttachmentId++, preview: URL.createObjectURL(image.file) })));
  }, [changeAttachments]);

  const show = useCallback((next: BoxNotice | null) => {
    setNotice(next === null ? null : { ...next, unknownKeys: [] });
  }, []);

  const endStopping = useCallback(() => {
    if (stoppingTimer.current !== null) clearTimeout(stoppingTimer.current);
    stoppingTimer.current = null;
    setStopping(false);
  }, []);

  // C3: stopping ends when the agent's state changes (it is no longer working), or after STOP_WATCH_MS.
  useEffect(() => {
    if (!working) endStopping();
  }, [working, endStopping]);

  // R7.3: Claude Code's box holds text after a Stop. The page's line it holds comes back here.
  const handedBack = useCallback((handBack: HandBack) => {
    if (!live.current) return;
    let to: ReturnedTo | null = null;
    if (handBack.line !== null) {
      if (valueNow.current.trim() === '' && walk.current === null) {
        setValue(handBack.line.text);
        to = 'box';
      } else {
        if (handBack.line.text.trim() !== '') remember(handBack.line.text);
        to = 'history';
      }
      // It was stopped before Claude Code recorded it: no longer the view's to draw as sent.
      channel.dismiss(handBack.line.key);
      // Its images come back from the page's copy (R5.6).
      bringBack(handBack.line.images, []);
    }
    show(handBackNotice(handBack, to));
  }, [channel, remember, setValue, show, bringBack]);

  // Spec 2337 R5.1: this page's line with images, until Tower has answered it, can be stopped too.
  const canStop = (working || lines.lines.some(line => line.progress === 'sending' && imageCount(line.images) > 0)) && !stopping;

  const stop = useCallback(() => {
    if (!canStop) return;
    setStopping(true);
    stoppingTimer.current = setTimeout(endStopping, STOP_WATCH_MS);
    void channel.press('escape', handedBack).then(answer => {
      if (!live.current) return;
      const said = keyNotice('escape', answer, name);
      if (said !== null) show(said);
      // Nothing was written, or this page's line was cancelled (R4.8) and has come back: Stop takes a press
      // again at once. Written, or not known: it waits (C3).
      const waits = answer.status === 'unknown' || (answer.status === 'written' && answer.cancelled !== true);
      if (!waits) endStopping();
    });
  }, [canStop, channel, handedBack, endStopping, show, name]);

  /** Clear it and Press Enter: one key, its answer said in the notice. */
  const pressFromNotice = useCallback((key: 'clear-composer' | 'enter') => {
    if (pressing) return;
    setPressing(true);
    void channel.press(key).then(answer => {
      if (!live.current) return;
      setPressing(false);
      show(keyNotice(key, answer, name));
    });
  }, [channel, pressing, show, name]);

  const clearTyping = useCallback((scope: ClearScope) => {
    if (scope === 'all') history.clearAllTabs();
    else history.clear();
    walk.current = null;
    walked.current = [];
    draft.current = '';
    if (draftTimer.current !== null) clearTimeout(draftTimer.current);
    draftTimer.current = null;
    setValue('');
  }, [history, setValue]);

  /**
   * Spec 2414, R5.4: a line written whose turn was stopped before the program recorded it, back as a line
   * Tower did not write comes back: its text into the box when it is empty, else the history; its images
   * from the page's copies; the notice saying so. It leaves the view's list.
   */
  const stoppedBack = useCallback((line: PageLine) => {
    if (!live.current) return;
    let to: ReturnedTo;
    if (valueNow.current.trim() === '' && walk.current === null) {
      setValue(line.text);
      to = 'box';
    } else {
      if (line.text.trim() !== '') remember(line.text);
      to = 'history';
    }
    bringBack(line.images, []);
    channel.dismiss(line.key);
    show(returnedNotice('stopped', to, 0, name, returnedWhat(line.text, line.images)));
  }, [channel, remember, setValue, show, bringBack, name]);

  useImperativeHandle(ref, () => ({ pressEnter: () => pressFromNotice('enter'), clearTyping, stoppedBack }), [pressFromNotice, clearTyping, stoppedBack]);

  /** What a take's answer does to the box: its text, the history, the notice (Issue #2260). */
  const applyTake = useCallback((effect: TakeEffect, own: string) => {
    if (effect.forgetPut === true) lastPut.current = null;
    let toHistory = false;
    if (effect.box !== undefined) {
      // Typed into meanwhile: what the box holds now stays, and the terminal's draft goes to the history.
      if (valueNow.current === own && walk.current === null) setValue(effect.box);
      else {
        remember(effect.box);
        toHistory = effect.box.trim() !== '';
      }
    }
    if (effect.remember !== undefined && effect.remember.trim() !== '') remember(effect.remember);
    if (effect.notice === 'clear') setNotice(current => (current?.draft === true || (effect.emptied === true && current?.clearIt === true) ? null : current));
    else if (effect.notice !== undefined) show(effect.notice);
    // Said, so the terminal's text does not just vanish from where the person looked for it.
    if (toHistory && (effect.notice === undefined || effect.notice === 'clear')) show({ text: toHistoryText(name), openTerminal: false, draft: true });
  }, [remember, setValue, show, name]);

  /**
   * Take the terminal's draft (Issue #2260): on entering the view, after a refused line, or for the
   * differing notice's actions (`theirs`: this box's text gives way; `mine`: the terminal's, `discard`).
   */
  const take = useCallback((why: TakeWhy, discard?: string) => {
    const own = valueNow.current;
    if (moving.current && (why === 'theirs' || why === 'mine')) {
      // The person's action, not done: said, as any refusal of it is.
      applyTake(takeEffect({ status: 'not-sent', reason: 'busy' }, own, why, name, discard), own);
      return;
    }
    if (!channel.movesDrafts || moving.current || walk.current !== null) return;
    const token = draftToken();
    const request: DraftRequest = { op: 'take', text: why === 'theirs' ? '' : own, token };
    if (lastPut.current !== null) request.put = lastPut.current;
    if (discard !== undefined) request.discard = discard;
    moving.current = true;
    void channel.draft(request).then(answer => {
      moving.current = false;
      // This take answers for an entering made while it was in flight.
      takeAfter.current = false;
      if (!live.current) return;
      if (answer.status === 'unknown') {
        // The program's box may have been emptied with its text in the answer lost: claimed back once
        // connected, and a connection asked for now.
        unclaimed.current = { token, own, why, ...(discard === undefined ? {} : { discard }) };
        channel.wake();
      }
      applyTake(takeEffect(answer, own, why, name, discard), own);
      // Flipped to the terminal while this was in flight: the draft follows now.
      if (putAfter.current) {
        putAfter.current = false;
        putNow.current();
      }
    });
  }, [channel, applyTake, name]);

  /**
   * Claim back a take whose answer was lost (Issue #2260): Tower answers from what it kept by the take's
   * token, never reading or writing the program's box, so it may run on any page, focused or not.
   */
  const claim = useCallback(() => {
    const lost = unclaimed.current;
    if (lost === null || moving.current || !channel.movesDrafts) return;
    moving.current = true;
    void channel.draft({ op: 'claim', text: '', token: lost.token }).then(answer => {
      moving.current = false;
      if (!live.current) return;
      if (answer.status === 'taken' || answer.status === 'empty') {
        unclaimed.current = null;
        if (answer.status === 'taken') applyTake(takeEffect(answer, lost.own, lost.why, name, lost.discard), lost.own);
      }
      if (putAfter.current) {
        putAfter.current = false;
        putNow.current();
      } else if (takeAfter.current) {
        takeAfter.current = false;
        if (shownNow.current) enterNow.current();
      }
    });
  }, [channel, applyTake, name]);
  claimNow.current = claim;

  /** Put the box's draft into the program's empty box, on flipping to this agent's terminal (Issue #2260). */
  const put = useCallback(() => {
    if (!channel.movesDrafts || walk.current !== null) return;
    // R5.8: the program's box cannot be given the images; the draft stays here whole.
    if (attachmentsNow.current.length > 0) {
      show(IMAGES_STAY);
      return;
    }
    const text = valueNow.current;
    const cleaned = cleanLine(text);
    if (cleaned === null) return;
    if (moving.current) {
      putAfter.current = true;
      return;
    }
    // The program would show it only as a placeholder, which no one can edit there or read back here.
    if (program.staysAsPlaceholder(cleaned.text)) {
      show(pastedStays(name));
      return;
    }
    moving.current = true;
    void channel.draft({ op: 'put', text: cleaned.text }).then(answer => {
      moving.current = false;
      if (!live.current) return;
      const effect = putEffect(answer, cleaned.text, name);
      if (effect.put !== undefined) lastPut.current = effect.put;
      if (effect.moved && valueNow.current === text && walk.current === null) setValue('');
      show(effect.notice);
      // Back in the view while this was in flight: the draft follows the person back.
      if (takeAfter.current) {
        takeAfter.current = false;
        if (shownNow.current) enterNow.current();
      }
    });
  }, [channel, setValue, show, program, name]);
  putNow.current = put;

  /**
   * The person entered the view on this page (Issue #2260): shown, visible again, or focus in the box.
   * Taken now; after a put in flight; or, while not connected, once the connection is ready.
   */
  const enter = useCallback(() => {
    if (readinessNow.current !== 'ready') {
      enterPending.current = true;
      return;
    }
    if (moving.current) {
      takeAfter.current = true;
      return;
    }
    take('enter');
  }, [take]);
  enterNow.current = enter;

  // Entering the view: shown (Issue #2260).
  useEffect(() => {
    if (!shown) {
      enterPending.current = false;
      takeAfter.current = false;
      return;
    }
    putAfter.current = false;
    enterNow.current();
  }, [shown]);

  // Connected: an entering made while not connected is taken now, and only on a page with focus. A
  // connection that comes back alone (a Tower restart, a network blip) takes nothing: a page left
  // open on another device must not empty the program's box under the person typing at the terminal.
  // A take whose answer was lost is claimed back first (it touches no box).
  useEffect(() => {
    if (lines.readiness !== 'ready') return;
    if (unclaimed.current !== null) claimNow.current();
    if (!enterPending.current) return;
    enterPending.current = false;
    if (shownNow.current && document.hasFocus()) enterNow.current();
  }, [lines.readiness]);

  // Leaving the view for this agent's terminal: the draft goes there (Issue #2260).
  const wasShown = useRef(shown);
  useEffect(() => {
    const leftForTerminal = wasShown.current && !shown && terminalShown;
    wasShown.current = shown;
    if (leftForTerminal) put();
  }, [shown, terminalShown, put]);

  // Grow to six rows, then scroll.
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const style = window.getComputedStyle(element);
    const lineHeight = parseFloat(style.lineHeight) || 22;
    const frame = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0), lineHeight * BOX_MAX_ROWS + frame)}px`;
  }, [value]);

  // Lines that came back: into the box if it is empty, else the history; one notice for them.
  useEffect(() => {
    const back = lines.lines.filter(line => cameBack(line.progress) && !handled.current.has(line.key));
    if (back.length === 0) return;
    let to: ReturnedTo | null = null;
    for (const line of back) {
      handled.current.add(line.key);
      let where: ReturnedTo;
      if (valueNow.current.trim() === '' && walk.current === null) {
        setValue(line.text);
        where = 'box';
      } else {
        if (line.text.trim() !== '') remember(line.text);
        where = 'history';
      }
      to ??= where;
      // Its images come back into the box whichever way its text went (R5.3).
      bringBack(line.images, line.progress === 'image-missing' ? line.missing ?? [] : []);
      // A line whose fate is not known stays for the record to show it (detail 1).
      if (line.progress !== 'unknown') channel.dismiss(line.key);
    }
    const first = back[0]!;
    setNotice({
      ...returnedNotice(first.progress, to ?? 'history', back.length - 1, name, returnedWhat(first.text, first.images), whatHeld(first.images ?? []).many),
      unknownKeys: back.filter(line => line.progress === 'unknown').map(line => line.key),
    });
    // The program's box holds text: what it holds is said, or comes into this box (Issue #2260).
    if (back.some(line => line.progress === 'composer-busy')) take('composer-busy');
  }, [lines, channel, setValue, remember, take, bringBack, name]);

  // The record showed every line the notice could not vouch for: it was sent after all.
  useEffect(() => {
    if (notice === null || notice.unknownKeys.length === 0) return;
    if (notice.unknownKeys.every(key => seen.has(key))) setNotice(null);
  }, [notice, seen]);

  // Try again when the page is visible again or the device back online (detail 2).
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden) return;
      channel.wake();
      // Entering the view again (Issue #2260).
      if (shown) enter();
    };
    const onOnline = () => channel.wake();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [channel, shown, enter]);

  // R8.1: focus on a fine pointer when the tab is opened in Conversation mode; never on touch. A tab
  // flipped by its own control keeps the focus there (Issue #2226: the icon keeps it, its arrow opens
  // its panel): the box does not take focus from anything in its own tab.
  useEffect(() => {
    const element = box.current;
    if (!shown || element === null) return;
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    const focused = document.activeElement;
    const ownTab = element.closest('.agent-pane');
    if (focused !== null && focused !== document.body && ownTab?.contains(focused)) return;
    element.focus({ preventScroll: true });
  }, [shown]);

  const send = useCallback(() => {
    const text = valueNow.current;
    const held = attachmentsNow.current;
    if (text.trim() === '' && held.length === 0) return;
    // R10.2: the menu would open in the terminal, where the page cannot see it. The text stays. By the
    // program's own list: Claude Code's is never applied to another program (Spec 2414, R3.4).
    if (program.menuCommand(text) !== null) {
      show(MENU_NOTICE);
      return;
    }
    // R3.7: the program reads a command only at the start of its box, where the images would be.
    if (held.length > 0 && lineIsCommand(text)) {
      show({ text: `${commandImagesText(held)}: nothing was sent.`, openTerminal: false });
      return;
    }
    // R3.6, R3.5: Send waits for the uploads, and for a line within the limit.
    const block = imagesBlock(held);
    if (block !== null) {
      const why = imagesBlockText(block, held);
      show({ text: `Not sent: ${why.charAt(0).toLowerCase()}${why.slice(1)}.`, openTerminal: false });
      return;
    }
    const result = channel.send(text, lineImages(held));
    if (!result.sent) {
      show(refusedNotice(result.reason, whatHeld(held).many));
      return;
    }
    onSent(result.key);
    walk.current = null;
    draft.current = '';
    setValue('');
    // The images are the sent line's now, and their object URLs the view's (`onSent`).
    changeAttachments(() => []);
    setNotice(null);
    if (text.trim() !== '') remember(text);
    saveDraft();
  }, [channel, onSent, remember, saveDraft, setValue, show, changeAttachments, program]);

  const walkHistory = useCallback((step: -1 | 1): boolean => {
    if (step === -1) {
      if (walk.current === 0) return false;
      if (walk.current === null) {
        const entries = history.entries();
        if (entries.length === 0) return false;
        walked.current = entries;
        draft.current = valueNow.current;
        walk.current = entries.length - 1;
      } else {
        walk.current -= 1;
      }
      setValue(walked.current[walk.current]!);
      return true;
    }
    if (walk.current === null) return false;
    walk.current += 1;
    if (walk.current >= walked.current.length) {
      walk.current = null;
      setValue(draft.current);
    } else {
      setValue(walked.current[walk.current]!);
    }
    return true;
  }, [history, setValue]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const element = event.currentTarget;
    const caret = caretLines(element.value, element.selectionStart, element.selectionEnd);
    const action = boxKeyAction(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        isComposing: event.nativeEvent.isComposing,
        keyCode: event.keyCode,
      },
      {
        // A box holding images alone is not empty: Enter sends them.
        empty: element.value.trim() === '' && attachmentsNow.current.length === 0,
        caretOnFirstLine: caret.first,
        caretOnLastLine: caret.last,
        walkingHistory: walk.current !== null,
        canStop,
      },
    );
    switch (action) {
      case 'native':
        return;
      case 'nothing':
        event.preventDefault();
        return;
      case 'send':
        event.preventDefault();
        send();
        return;
      case 'stop':
        event.preventDefault();
        stop();
        return;
      case 'back-to-draft':
        event.preventDefault();
        walk.current = null;
        setValue(draft.current);
        return;
      case 'history-previous':
      case 'history-next':
        if (walkHistory(action === 'history-previous' ? -1 : 1)) event.preventDefault();
        return;
    }
  };

  /**
   * R3.1: a paste holding an image attaches each, and its plain text goes in at the caret as a text paste
   * would. A paste holding no image is the browser's own.
   */
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = pastedImages(event.clipboardData.items);
    if (files.length === 0) return;
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    const element = event.currentTarget;
    if (text !== '') {
      element.setRangeText(text, element.selectionStart, element.selectionEnd, 'end');
      typed(element.value);
    }
    attach(files);
  };

  // R3.3: images dropped on the box are attached as pasted ones are; anything else dropped is the browser's.
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const files = droppedImages(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    attach(files);
  };

  // Spec 2414, R2.2: the program's note on a line that goes as a paste; Codex has none.
  const pastedNote = useMemo(() => {
    const cleaned = cleanLine(value);
    return cleaned === null ? null : program.pastedNote(cleaned.text);
  }, [value, program]);
  const empty = value.trim() === '' && attachments.length === 0;
  const block = imagesBlock(attachments);
  const menuHint = value.startsWith('/') || value.startsWith('@');

  return (
    <div className="cv-input" onDragOver={onDragOver} onDrop={onDrop}>
      {notice !== null && (
        <InputNotice
          notice={notice}
          openTerminal={openTerminal}
          clearIt={() => pressFromNotice('clear-composer')}
          useTheirs={() => take('theirs')}
          keepMine={() => take('mine', notice.differs?.theirs)}
          pressing={pressing}
          dismiss={() => setNotice(null)}
        />
      )}
      {notKeeping && (
        <p className="cv-input-note cv-input-note-with-action" role="status">
          <span>{NOT_KEEPING_TEXT}</span>
          <button type="button" className="cv-control" aria-label="Dismiss" onClick={() => setNotKeeping(false)}>×</button>
        </p>
      )}
      {menuHint && (
        <p className="cv-input-note cv-input-note-with-action cv-input-hint">
          <span>{MENU_HINT_TEXT}</span>
          <button type="button" className="cv-control" onClick={openTerminal}>Open terminal</button>
        </p>
      )}
      {pastedNote !== null && <p className="cv-input-note">{pastedNote}</p>}
      {attachments.length > LINE_IMAGES_MAX && <p className="cv-input-note" role="status">{tooManyText(attachments)}</p>}
      <Attachments attachments={attachments} remove={removeImage} retry={retryImage} />
      <div className="cv-input-row">
        <AttachButton unavailable={unavailable} attach={attach} />
        <textarea
          ref={box}
          className="cv-input-box"
          rows={1}
          value={value}
          aria-label="Type to the agent"
          placeholder="Type to the agent"
          enterKeyHint="send"
          autoComplete="off"
          spellCheck
          onChange={event => typed(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onFocus={enter}
        />
        <SendButton disabled={empty || block !== null} why={block === null ? null : imagesBlockText(block, attachments)} onSend={send} />
        <StopButton enabled={canStop} stopping={stopping} onStop={stop} />
      </div>
      <span className="cv-sr-only" role="status">{stopping ? 'Stopping…' : ''}</span>
    </div>
  );
}
