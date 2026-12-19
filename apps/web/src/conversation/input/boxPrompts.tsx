/**
 * What a line the box sent draws beside its text: its small word (Spec 2141 D3) and its images (Spec 2337
 * R6); and the record's prompts that are such lines.
 * A line is drawn as the person's prompt from the moment it is sent, with Sending…, Waiting to send,
 * Sent or Queued under its text; the recorded prompt that takes its place keeps "Sent", so the item
 * does not change shape. The record's prompts that are lines this page sent are given by entry uuid,
 * with the control characters the page removed from each (detail 3) and the page's copies of its images.
 *
 * The images are thumbnails above the text, from the page's own copies: nothing is fetched to draw one
 * (R6.1). Each stands in a square of its own from the first draw, so the list does not move, and a reader
 * at its bottom stays there, when an image is decoded. Its documents follow them, each as its name and,
 * from the page's copy, its size (Issue #2460): never drawn, and never as Tower's path.
 */

import { createContext } from 'react';
import { imagePosition } from './attachments.js';
import { FileChip } from './AttachmentStrip.js';
import type { LineImage } from './lineChannel.js';

/** A recorded prompt that is a line this page sent. */
export interface BoxPrompt {
  /** The control characters the page removed from it. */
  removed: number;
  /** The page's copies of its images, in the order attached; none on a line without. */
  images: readonly LineImage[];
}

export const BoxPromptsContext = createContext<ReadonlyMap<string, BoxPrompt>>(new Map());

/** A sent line's images (R5.1, R6.2), named by position; the file's name is the tooltip. */
export function LineImages({ images }: { images: readonly LineImage[] }) {
  return (
    <ul className="cv-line-images" aria-label="Images sent">
      {images.map((image, index) => (
        <li key={index}>
          <img className="cv-line-image" src={image.preview} alt={imagePosition(index, images.length)} title={image.name} />
        </li>
      ))}
    </ul>
  );
}

/** A line's documents (Issue #2460): each its name, and its size where the page has its copy. */
export function LineFiles({ files }: { files: readonly { name: string; size: number | null }[] }) {
  return (
    <ul className="cv-line-images cv-line-files" aria-label="Files sent">
      {files.map((file, index) => (
        <li key={index}>
          <FileChip name={file.name} size={file.size} />
        </li>
      ))}
    </ul>
  );
}

export function SentWord({ word, removed, sentKey }: { word: string; removed: number; sentKey?: number }) {
  return (
    <p className="cv-sent-word" data-sent-key={sentKey}>
      <span className="cv-sent-word-text">{word}</span>
      {removed > 0 && (
        <span className="cv-sent-removed">
          {' · '}{removed} control {removed === 1 ? 'character' : 'characters'} removed
        </span>
      )}
    </p>
  );
}
