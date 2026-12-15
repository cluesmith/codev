/**
 * The box's images (Spec 2337 R3): the strip of thumbnails above the text, and the attach button at the
 * start of the box's row.
 *
 * - **The strip** (R3.6, R6.2): each image in the order attached, at most 64 px on its long side, named
 *   by its position ("Image 1 of 2"), with a remove control in every state; "Uploading" while its
 *   request runs; "Not uploaded", the reason and **Try again** when it failed.
 * - **The button** (R3.2, R3.8): the device's own picker for images, more than one at a time (on a phone:
 *   photos, camera, files). Always drawn in its place; enabled only while images may be attached, and
 *   otherwise described with why. At least 44 px on a phone.
 */

import { useId, useRef, type ChangeEvent } from 'react';
import { IMAGE_ACCEPT, imagePosition, type Attachment } from './attachments.js';

export interface AttachmentsProps {
  attachments: readonly Attachment[];
  remove(id: number): void;
  retry(id: number): void;
}

export function Attachments({ attachments, remove, retry }: AttachmentsProps) {
  if (attachments.length === 0) return null;
  const count = attachments.length;
  return (
    // `data-codev-unsent`: pictures not yet sent, which a reload for a new build waits on (Issue #2375).
    <ul className="cv-attachments" aria-label="Attached images" data-codev-unsent="">
      {attachments.map((item, index) => {
        const position = imagePosition(index, count);
        return (
          <li key={item.id} className="cv-attachment" data-state={item.state}>
            <span className="cv-attachment-main">
              <img className="cv-attachment-thumb" src={item.preview} alt={position} title={item.name} />
              <button
                type="button"
                className="cv-control cv-attachment-remove"
                aria-label={`Remove ${position.toLowerCase()}`}
                title="Remove"
                onClick={() => remove(item.id)}
              >
                <svg className="cv-input-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
                  <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </button>
            </span>
            {item.state === 'uploading' && <span className="cv-attachment-state" role="status">Uploading</span>}
            {item.state === 'failed' && (
              <span className="cv-attachment-state cv-attachment-failed">
                <span>Not uploaded: {item.reason}</span>
                <button type="button" className="cv-control" aria-label={`Try again: ${position.toLowerCase()}`} onClick={() => retry(item.id)}>
                  Try again
                </button>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface AttachButtonProps {
  /** Why images cannot be attached now (R3.8), or null when they can. */
  unavailable: string | null;
  attach(files: File[]): void;
}

export function AttachButton({ unavailable, attach }: AttachButtonProps) {
  const picker = useRef<HTMLInputElement>(null);
  const describedBy = useId();
  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    // The same file may be picked again next time.
    event.target.value = '';
    attach(files);
  };
  return (
    <>
      <button
        type="button"
        className="cv-control cv-input-attach"
        aria-label="Attach an image"
        title={unavailable ?? 'Attach an image'}
        aria-describedby={unavailable === null ? undefined : describedBy}
        disabled={unavailable !== null}
        onClick={() => picker.current?.click()}
      >
        <svg className="cv-input-icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false">
          <path
            d="M13.5 7.5 8 13a3.5 3.5 0 0 1-5-5l5.8-5.8a2.3 2.3 0 0 1 3.3 3.3L6.3 11.3a1.2 1.2 0 0 1-1.6-1.6L10 4.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {unavailable !== null && <span id={describedBy} className="cv-sr-only">{unavailable}</span>}
      <input ref={picker} type="file" accept={IMAGE_ACCEPT} multiple hidden tabIndex={-1} aria-hidden="true" onChange={picked} />
    </>
  );
}
