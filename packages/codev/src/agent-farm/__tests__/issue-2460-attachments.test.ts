/**
 * Issue #2460: PDFs and text documents beside images. The one list's type check, Tower's own check of an
 * upload by its bytes, the name a document is kept under, and the `Attached: <path>` lines a line's
 * documents are written as. The store cases run in a temporary folder passed in: never the real
 * `~/.agent-farm`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ATTACHMENT_ACCEPT,
  NOT_ATTACHABLE,
  UPLOAD_NAME,
  UPLOAD_STEM_MAX,
  attachmentType,
  splitAttached,
  uploadExtension,
  uploadKind,
  uploadShownName,
  uploadStem,
  withAttached,
} from '@cluesmith/codev-types';
import { ownPasteImage, pasteImageDir, writePasteImage } from '../servers/paste-images.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const PDF = Buffer.from('%PDF-1.7\n%invented\n1 0 obj\n<<>>\nendobj\n', 'latin1');
const TEXT = Buffer.from('# Notes\nSome invented notes, café.\n');
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('attachmentType: the page\'s check before any upload', () => {
  it('an image is what its stated type says; a document what its name says, whatever type the browser states', () => {
    expect(attachmentType({ name: 'photo', type: 'image/webp' })?.extension).toBe('webp');
    expect(attachmentType({ name: 'paper.PDF', type: '' })?.kind).toBe('pdf');
    expect(attachmentType({ name: 'data.csv', type: 'application/vnd.ms-excel' })?.extension).toBe('csv');
    expect(attachmentType({ name: 'README.markdown', type: '' })?.extension).toBe('md');
    expect(attachmentType({ name: 'app.log', type: 'text/x-log' })?.extension).toBe('log');
    expect(attachmentType({ name: 'scan.jpeg', type: '' })?.extension).toBe('jpg');
    // A PDF without the extension: Tower knows a PDF by its bytes.
    expect(attachmentType({ name: 'scan', type: 'application/pdf' })?.kind).toBe('pdf');
  });

  it('text only by its name, as Tower takes it: a text type stated for a name off the list is refused before any upload', () => {
    for (const file of [
      { name: 'README', type: 'text/plain' },
      { name: 'LICENSE', type: 'text/plain' },
      { name: 'notes.text', type: 'text/plain' },
      { name: 'table', type: 'text/csv' },
      { name: 'data', type: 'application/json' },
    ]) expect(attachmentType(file), file.name).toBeNull();
  });

  it('refuses what is not on the list: office files, HEIC, archives, a name with no extension', () => {
    for (const file of [
      { name: 'letter.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      { name: 'old.doc', type: 'application/msword' },
      { name: 'sheet.xlsx', type: '' },
      { name: 'deck.pptx', type: '' },
      { name: 'photo.heic', type: 'image/heic' },
      { name: 'bundle.zip', type: 'application/zip' },
      { name: 'page.html', type: 'text/html' },
      { name: 'Makefile', type: '' },
    ]) expect(attachmentType(file), file.name).toBeNull();
  });

  it('the refusal names what is taken, and says office files are not', () => {
    expect(NOT_ATTACHABLE).toContain('PDFs');
    expect(NOT_ATTACHABLE).toContain('not Word, Excel or other office files');
    expect(ATTACHMENT_ACCEPT.split(',')).toEqual(expect.arrayContaining(['application/pdf', '.pdf', '.txt', '.md', '.markdown', '.csv', '.json', '.log']));
  });
});

describe('uploadExtension: Tower\'s own check, by the bytes', () => {
  it('an image or a PDF is what its bytes begin as, whatever it is called', () => {
    expect(uploadExtension(PNG, null)).toBe('png');
    expect(uploadExtension(PNG, 'actually.pdf')).toBe('png');
    expect(uploadExtension(PDF, null)).toBe('pdf');
    expect(uploadExtension(PDF, 'notes.txt')).toBe('pdf');
  });

  it('text is taken only under a name with a text extension, and kept under it', () => {
    expect(uploadExtension(TEXT, 'notes.md')).toBe('md');
    expect(uploadExtension(TEXT, 'notes.markdown')).toBe('md');
    expect(uploadExtension(TEXT, 'rows.CSV')).toBe('csv');
    expect(uploadExtension(Buffer.from('{"a":1}'), 'a.json')).toBe('json');
    expect(uploadExtension(TEXT, 'run.log')).toBe('log');
    expect(uploadExtension(TEXT, 'plain.txt')).toBe('txt');
  });

  it('refuses text with no name, or named as an image, a PDF or an office file, and anything that is not text', () => {
    expect(uploadExtension(TEXT, null)).toBeNull();
    expect(uploadExtension(TEXT, 'claims-to-be.png')).toBeNull();
    expect(uploadExtension(TEXT, 'claims-to-be.pdf')).toBeNull();
    expect(uploadExtension(TEXT, 'letter.docx')).toBeNull();
    expect(uploadExtension(ZIP, 'data.csv')).toBeNull();
    expect(uploadExtension(Buffer.from([0x61, 0x00, 0x62]), 'nul.txt')).toBeNull();
    expect(uploadExtension(Buffer.from([0x61, 0xff, 0xfe, 0x62]), 'not-utf8.txt')).toBeNull();
    expect(uploadExtension(Buffer.alloc(0), 'empty.txt')).toBeNull();
  });
});

describe('uploadStem: a document\'s own name, made safe', () => {
  it('keeps the last path part only, without its extension', () => {
    expect(uploadStem('../../etc/passwd.txt')).toBe('passwd');
    expect(uploadStem('C:\\Users\\someone\\report.pdf')).toBe('report');
    expect(uploadStem('/abs/dir/notes.md')).toBe('notes');
  });

  it('every run of anything but ASCII letters, digits, dot, underscore and dash is one dash; accents dropped; no dot or dash at either end', () => {
    expect(uploadStem('Q3 report (final).pdf')).toBe('Q3-report-final');
    expect(uploadStem('Rapport été.pdf')).toBe('Rapport-ete');
    expect(uploadStem('.hidden.txt')).toBe('hidden');
    expect(uploadStem('a\u0000b\nc.txt')).toBe('a-b-c');
    expect(uploadStem('$(rm -rf ~);`x`.md')).toBe('rm--rf-x');
  });

  it('nothing left is `file`; a long name is cut to the limit', () => {
    expect(uploadStem('日本語.pdf')).toBe('file');
    expect(uploadStem('---.pdf')).toBe('file');
    expect(uploadStem('')).toBe('file');
    const long = uploadStem(`${'x'.repeat(200)}.pdf`);
    expect(long).toHaveLength(UPLOAD_STEM_MAX);
  });

  it('a stored name made from it is one the route gives, and reads back as a document', () => {
    const stored = `paste-${UUID}-${uploadStem('../x/Q3 report.pdf')}.pdf`;
    expect(stored).toMatch(UPLOAD_NAME);
    expect(uploadKind(`/state/paste-images/${stored}`)).toBe('document');
    expect(uploadShownName(`/state/paste-images/${stored}`)).toBe('Q3-report.pdf');
    expect(uploadKind(`/state/paste-images/paste-${UUID}.png`)).toBe('image');
    expect(uploadKind('/state/paste-images/report.pdf')).toBeNull();
    expect(uploadKind(`/state/paste-images/paste-${UUID}-x.docx`)).toBeNull();
  });
});

describe('withAttached and splitAttached: a line\'s documents as words', () => {
  const PAPER = `/state/paste-images/paste-${UUID}-paper.pdf`;
  const NOTES = `/state/paste-images/paste-${UUID}-notes.md`;

  it('each path on a line of its own after the text, as "Attached: <path>"; a line of documents alone never starts with /', () => {
    expect(withAttached('read these', [PAPER, NOTES])).toBe(`read these\nAttached: ${PAPER}\nAttached: ${NOTES}`);
    expect(withAttached('', [PAPER])).toBe(`Attached: ${PAPER}`);
    expect(withAttached('', [PAPER]).startsWith('/')).toBe(false);
    expect(withAttached('as it is', [])).toBe('as it is');
  });

  it('text ending in an @ word gets its one space before the new line, so Claude Code\'s file picker is closed', () => {
    expect(withAttached('look at @src/main.ts', [PAPER])).toBe(`look at @src/main.ts \nAttached: ${PAPER}`);
  });

  it('reads back what it wrote, and nothing else: a path the route does not name, or a line before the text\'s end, is text', () => {
    expect(splitAttached(withAttached('read these', [PAPER, NOTES]))).toEqual({ text: 'read these', documents: [PAPER, NOTES] });
    expect(splitAttached(`Attached: ${PAPER}\r\n`)).toEqual({ text: '', documents: [PAPER] });
    expect(splitAttached('Attached: /etc/passwd')).toEqual({ text: 'Attached: /etc/passwd', documents: [] });
    expect(splitAttached(`Attached: ${PAPER}\nmore words`)).toEqual({ text: `Attached: ${PAPER}\nmore words`, documents: [] });
  });

  it('a path named as Tower names a document but outside a folder named as its uploads folder stays text; a Windows path in one is a document', () => {
    const typed = `Attached: /home/a/notes/paste-${UUID}-notes.pdf`;
    expect(splitAttached(typed)).toEqual({ text: typed, documents: [] });
    expect(splitAttached(`Attached: paste-${UUID}-notes.pdf`)).toEqual({ text: `Attached: paste-${UUID}-notes.pdf`, documents: [] });
    const windows = `C:\\Users\\a\\.agent-farm\\paste-images\\paste-${UUID}-notes.pdf`;
    expect(splitAttached(`look\nAttached: ${windows}`)).toEqual({ text: 'look', documents: [windows] });
  });
});

describe('the store keeps documents (writePasteImage, ownPasteImage)', () => {
  let state: string;
  let dir: string;

  beforeEach(() => {
    state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2460-state-')));
    dir = pasteImageDir(state);
  });

  afterEach(() => {
    fs.rmSync(state, { recursive: true, force: true });
  });

  it('a PDF under a name with path parts: kept in the folder, under its name made safe, and its own upload', () => {
    const written = writePasteImage(PDF, dir, {}, '../../outside/Q3 report.pdf');
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(path.dirname(written.path)).toBe(dir);
    expect(path.basename(written.path)).toMatch(new RegExp(`^paste-[0-9a-f-]{36}-Q3-report\\.pdf$`, 'u'));
    expect(fs.readFileSync(written.path)).toEqual(PDF);
    expect(fs.readdirSync(state)).toEqual(['paste-images']);
    expect(ownPasteImage(written.path, dir)).toBe('own');
  });

  it('a text file kept under its own extension, and its own upload', () => {
    const written = writePasteImage(TEXT, dir, {}, 'rows.csv');
    expect(written.ok && path.extname(written.path)).toBe('.csv');
    expect(written.ok && ownPasteImage(written.path, dir)).toBe('own');
  });

  it('an image keeps its name as before, whatever it was called', () => {
    const written = writePasteImage(PNG, dir, {}, 'holiday photo.png');
    expect(written.ok && path.basename(written.path)).toMatch(/^paste-[0-9a-f-]{36}\.png$/u);
  });

  it('refuses text named as an image or an office file with 415, writing nothing', () => {
    expect(writePasteImage(TEXT, dir, {}, 'claims-to-be.png')).toEqual({ ok: false, status: 415, error: NOT_ATTACHABLE });
    expect(writePasteImage(ZIP, dir, {}, 'sheet.xlsx')).toEqual({ ok: false, status: 415, error: NOT_ATTACHABLE });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('not-own: a document whose bytes are not what its name says', () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const textAsPdf = path.join(dir, `paste-${UUID}-paper.pdf`);
    fs.writeFileSync(textAsPdf, TEXT);
    const pdfAsText = path.join(dir, `paste-${UUID.replace('0f', '1f')}-notes.txt`);
    fs.writeFileSync(pdfAsText, PDF);
    const binaryAsText = path.join(dir, `paste-${UUID.replace('0f', '2f')}-rows.csv`);
    fs.writeFileSync(binaryAsText, ZIP);
    expect(ownPasteImage(textAsPdf, dir)).toBe('not-own');
    expect(ownPasteImage(pdfAsText, dir)).toBe('not-own');
    expect(ownPasteImage(binaryAsText, dir)).toBe('not-own');
  });
});
