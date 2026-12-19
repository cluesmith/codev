/**
 * The box's files (Spec 2337 R3; Issue #2460): the strip above the text, and the attach button at the
 * start of the box's row.
 *
 * - **The strip** (R3.6, R6.2): each file in the order attached, with a remove control in every state;
 *   "Uploading" while its request runs; "Not uploaded", the reason and **Try again** when it failed. An
 *   image is its thumbnail, at most 64 px on its long side, named by its place among the images ("Image
 *   1 of 2"). A document is its name and size in the strip's own small type, named by its name, and never
 *   drawn (Issue #2460).
 * - **The button** (R3.2, R3.8): the device's own picker for the files the list takes, more than one at a
 *   time (on a phone: photos, camera, files). Always drawn in its place; enabled only while files may be
 *   attached, and otherwise described with why. At least 44 px on a phone.
 */

import { useId, useRef, type ChangeEvent } from 'react';
import { IMAGE_ACCEPT, imagePosition, sizeText, whatHeld, type Attachment } from './attachments.js';

/** A document's name and size (Issue #2460): in the strip, and in a line sent. Never drawn. */
export function FileChip({ name, size }: { name: string; size: number | null }) {
  return (
    <span className="cv-attachment-file" title={name}>
      <span className="cv-attachment-file-name">{name}</span>
      {size !== null && <span className="cv-attachment-file-size">{sizeText(size)}</span>}
    </span>
  );
}

export interface AttachmentsProps {
  attachments: readonly Attachment[];
  remove(id: number): void;
  retry(id: number): void;
}

export function Attachments({ attachments, remove, retry }: AttachmentsProps) {
  if (attachments.length === 0) return null;
  const images = attachments.filter(item => item.kind === 'image');
  return (
    // `data-codev-unsent`: files not yet sent, which a reload for a new build waits on (Issue #2375).
    <ul className="cv-attachments" aria-label={`Attached ${whatHeld(attachments).many}`} data-codev-unsent="">
      {attachments.map(item => {
        const sameName = item.kind === 'document'
          ? attachments.filter(other => other.kind === 'document' && other.name === item.name)
          : [];
        const position = item.kind === 'image' ? imagePosition(images.indexOf(item), images.length) : sameName.length > 1 ? `${item.name} (${sameName.indexOf(item) + 1} of ${sameName.length})` : item.name;
        return (
          <li key={item.id} className="cv-attachment" data-state={item.state} data-kind={item.kind}>
            <span className="cv-attachment-main">
              {item.kind === 'image'
                ? <img className="cv-attachment-thumb" src={item.preview} alt={position} title={item.name} />
                : <FileChip name={item.name} size={item.file.size} />}
              <button
                type="button"
                className="cv-control cv-attachment-remove"
                aria-label={`Remove ${item.kind === 'image' ? position.toLowerCase() : position}`}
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
                <button
                  type="button"
                  className="cv-control"
                  aria-label={`Try again: ${item.kind === 'image' ? position.toLowerCase() : position}`}
                  onClick={() => retry(item.id)}
                >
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
  /** Why files cannot be attached now (R3.8), or null when they can. */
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
        aria-label="Attach a file"
        title={unavailable ?? 'Attach a file'}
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
