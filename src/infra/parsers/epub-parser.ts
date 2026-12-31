import { inflateRawSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { AppError } from '../../application/errors';
import type { EditorialUnit } from './editorial-structure';

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const MAX_EPUB_ENTRIES = 600;
const MAX_EPUB_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_EPUB_ENTRY_BYTES = 8 * 1024 * 1024;

type ZipEntry = {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

function findEndOfCentralDirectory(data: Buffer): number {
  const minOffset = Math.max(0, data.length - 65_557);
  for (let offset = data.length - 22; offset >= minOffset; offset--) {
    if (data.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) return offset;
  }
  return -1;
}

function readZipEntries(data: Buffer): Map<string, ZipEntry> {
  if (data.length < 22)
    throw new AppError('INVALID_FILE', 'O arquivo EPUB está corrompido ou incompleto.');
  const eocdOffset = findEndOfCentralDirectory(data);
  if (eocdOffset < 0)
    throw new AppError('INVALID_FILE', 'O arquivo EPUB não é um pacote ZIP válido.');
  const totalEntries = data.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = data.readUInt32LE(eocdOffset + 16);
  if (totalEntries > MAX_EPUB_ENTRIES)
    throw new AppError('INVALID_FILE', 'O arquivo EPUB possui entradas demais para processamento seguro.');
  const entries = new Map<string, ZipEntry>();
  let cursor = centralDirOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > data.length || data.readUInt32LE(cursor) !== ZIP_CD_SIGNATURE)
      throw new AppError('INVALID_FILE', 'Índice interno do EPUB inválido.');
    const compressionMethod = data.readUInt16LE(cursor + 10);
    const compressedSize = data.readUInt32LE(cursor + 20);
    const uncompressedSize = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28);
    const extraLength = data.readUInt16LE(cursor + 30);
    const commentLength = data.readUInt16LE(cursor + 32);
    const localHeaderOffset = data.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    if (nameEnd > data.length)
      throw new AppError('INVALID_FILE', 'Entrada corrompida no arquivo EPUB.');
    const name = data.subarray(cursor + 46, nameEnd).toString('utf8');
    totalUncompressed += uncompressedSize;
    if (uncompressedSize > MAX_EPUB_ENTRY_BYTES || totalUncompressed > MAX_EPUB_UNCOMPRESSED_BYTES)
      throw new AppError('INVALID_FILE', 'O conteúdo descompactado do EPUB excede o limite seguro.');
    entries.set(normalizeZipPath(name), {
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nameEnd + extraLength + commentLength;
  }
  return entries;
}

function normalizeZipPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function resolveRelativePath(baseFile: string, relativeTarget: string): string {
  const cleanTarget = decodeURIComponent(relativeTarget.split('#')[0] ?? '');
  const directory = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/')) : '';
  return normalizeZipPath(directory ? `${directory}/${cleanTarget}` : cleanTarget);
}

function extractEntryBuffer(data: Buffer, entry: ZipEntry): Buffer {
  const offset = entry.localHeaderOffset;
  if (offset + 30 > data.length || data.readUInt32LE(offset) !== ZIP_LOCAL_SIGNATURE)
    throw new AppError('INVALID_FILE', 'Cabeçalho local inválido no EPUB.');
  const nameLength = data.readUInt16LE(offset + 26);
  const extraLength = data.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > data.length)
    throw new AppError('INVALID_FILE', 'Dados truncados no arquivo EPUB.');
  const raw = data.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) return Buffer.from(raw);
  if (entry.compressionMethod === 8) {
    const inflated = inflateRawSync(raw, { maxOutputLength: MAX_EPUB_ENTRY_BYTES });
    return inflated;
  }
  throw new AppError('INVALID_FILE', 'Método de compressão do EPUB não suportado.');
}

function parseContainerOpfPath(xml: string): string | null {
  let opfPath: string | null = null;
  const parser = new SaxesParser();
  parser.on('opentag', (tag) => {
    if (tag.name.endsWith('rootfile') && typeof tag.attributes['full-path'] === 'string' && !opfPath) {
      opfPath = tag.attributes['full-path'];
    }
  });
  parser.write(xml).close();
  return opfPath;
}

function parseOpfSpine(xml: string): { spinePaths: string[]; tocPath: string | null } {
  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  const spineIds: string[] = [];
  let tocId: string | null = null;
  const parser = new SaxesParser();
  parser.on('opentag', (tag) => {
    const local = tag.name.includes(':') ? tag.name.slice(tag.name.indexOf(':') + 1) : tag.name;
    if (local === 'item' && typeof tag.attributes.id === 'string' && typeof tag.attributes.href === 'string') {
      manifest.set(tag.attributes.id, {
        href: tag.attributes.href,
        mediaType: typeof tag.attributes['media-type'] === 'string' ? tag.attributes['media-type'] : '',
        properties: typeof tag.attributes.properties === 'string' ? tag.attributes.properties : '',
      });
    } else if (local === 'spine' && typeof tag.attributes.toc === 'string') {
      tocId = tag.attributes.toc;
    } else if (local === 'itemref' && typeof tag.attributes.idref === 'string') {
      if (tag.attributes.linear !== 'no') spineIds.push(tag.attributes.idref);
    }
  });
  parser.write(xml).close();

  const spinePaths = spineIds
    .map((id) => manifest.get(id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item && /(?:html|xhtml|xml)/i.test(item.mediaType || item.href)))
    .map((item) => item.href);

  const navItem = [...manifest.values()].find((item) => /\bnav\b/.test(item.properties));
  const ncxItem = tocId ? manifest.get(tocId) : undefined;
  return { spinePaths, tocPath: navItem?.href ?? ncxItem?.href ?? null };
}

function parseTocLabels(xml: string, tocPath: string): Map<string, string> {
  const labels = new Map<string, string>();
  const parser = new SaxesParser();
  let inAnchorHref: string | null = null;
  let anchorText = '';
  let inNavLabelText = false;
  let navLabelText = '';
  const localName = (name: string) => (name.includes(':') ? name.slice(name.indexOf(':') + 1).toLowerCase() : name.toLowerCase());

  parser.on('opentag', (tag) => {
    const name = localName(tag.name);
    if (name === 'a' && typeof tag.attributes.href === 'string') {
      inAnchorHref = resolveRelativePath(tocPath, tag.attributes.href);
      anchorText = '';
    } else if (name === 'text') {
      inNavLabelText = true;
      navLabelText = '';
    } else if (name === 'content' && typeof tag.attributes.src === 'string' && navLabelText.trim()) {
      const target = resolveRelativePath(tocPath, tag.attributes.src);
      if (!labels.has(target)) labels.set(target, navLabelText.trim());
    }
  });
  parser.on('text', (value) => {
    if (inAnchorHref !== null) anchorText += value;
    if (inNavLabelText) navLabelText += value;
  });
  parser.on('closetag', (tag) => {
    const name = localName(tag.name);
    if (name === 'a' && inAnchorHref !== null) {
      const clean = anchorText.replace(/\s+/g, ' ').trim();
      if (clean && !labels.has(inAnchorHref)) labels.set(inAnchorHref, clean);
      inAnchorHref = null;
      anchorText = '';
    } else if (name === 'text') {
      inNavLabelText = false;
    }
  });
  try {
    parser.write(xml).close();
  } catch {
    return labels;
  }
  return labels;
}

const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'blockquote', 'li', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'dt', 'dd']);
const SKIP_TAGS = new Set(['script', 'style', 'head', 'svg', 'math']);

function extractChapterFromHtml(html: string): { title: string | null; text: string } {
  const blocks: string[] = [];
  let headingTitle: string | null = null;
  let current = '';
  let currentTag: string | null = null;
  let skipDepth = 0;
  let inPre = false;

  const flush = (tag?: string) => {
    const text = inPre ? current.replace(/\r\n?/g, '\n').trimEnd() : current.replace(/\s+/g, ' ').trim();
    current = '';
    if (!text) return;
    if (tag && /^h[1-3]$/.test(tag) && !headingTitle && text.length <= 140) headingTitle = text;
    if (tag === 'li') blocks.push(`- ${text}`);
    else if (tag === 'pre') blocks.push(`\`\`\`\n${text}\n\`\`\``);
    else if (tag && /^h[1-6]$/.test(tag)) blocks.push(`${'#'.repeat(Number(tag[1]))} ${text}`);
    else blocks.push(text);
  };

  const parser = new SaxesParser();
  const localName = (name: string) => (name.includes(':') ? name.slice(name.indexOf(':') + 1).toLowerCase() : name.toLowerCase());
  parser.on('opentag', (tag) => {
    const name = localName(tag.name);
    if (SKIP_TAGS.has(name)) {
      skipDepth++;
      return;
    }
    if (skipDepth > 0) return;
    if (name === 'br') {
      current += '\n';
      return;
    }
    if (BLOCK_TAGS.has(name)) {
      if (current.trim()) flush(currentTag ?? undefined);
      currentTag = name;
      if (name === 'pre') inPre = true;
    }
  });
  parser.on('text', (value) => {
    if (skipDepth > 0) return;
    current += value;
  });
  parser.on('closetag', (tag) => {
    const name = localName(tag.name);
    if (SKIP_TAGS.has(name)) {
      skipDepth = Math.max(0, skipDepth - 1);
      return;
    }
    if (skipDepth > 0) return;
    if (BLOCK_TAGS.has(name)) {
      flush(name);
      if (name === 'pre') inPre = false;
      currentTag = null;
    }
  });

  try {
    parser.write(html).close();
  } catch {
    // Graceful HTML fallback for non-strict XHTML EPUB chapters.
    const stripped = html
      .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<(?:\/?(?:p|div|h[1-6]|li|blockquote|pre|br|section|article))[^>]*>/gi, '\n\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const firstLine = stripped.split('\n').find((line) => line.trim().length > 0 && line.trim().length <= 120) ?? null;
    return { title: firstLine, text: stripped };
  }
  if (current.trim()) flush(currentTag ?? undefined);
  return { title: headingTitle, text: blocks.join('\n\n').trim() };
}

export function extractEpubDocument(data: Buffer): { text: string; units: EditorialUnit[] } {
  const entries = readZipEntries(data);
  if (entries.has('META-INF/encryption.xml')) {
    const encryptionXml = extractEntryBuffer(data, entries.get('META-INF/encryption.xml')!).toString('utf8');
    if (/<(?:[\w-]+:)?EncryptedData\b/i.test(encryptionXml) && !/font-obfuscation/i.test(encryptionXml)) {
      throw new AppError('INVALID_FILE', 'EPUBs protegidos por DRM não são suportados. Envie uma versão sem DRM.');
    }
  }
  const containerEntry = entries.get('META-INF/container.xml');
  if (!containerEntry)
    throw new AppError('INVALID_FILE', 'O arquivo EPUB não possui META-INF/container.xml.');
  const opfRelPath = parseContainerOpfPath(extractEntryBuffer(data, containerEntry).toString('utf8'));
  if (!opfRelPath)
    throw new AppError('INVALID_FILE', 'Não foi possível localizar o manifesto do EPUB.');
  const opfPath = normalizeZipPath(opfRelPath);
  const opfEntry = entries.get(opfPath);
  if (!opfEntry)
    throw new AppError('INVALID_FILE', 'O manifesto OPF do EPUB não foi encontrado.');
  const { spinePaths, tocPath } = parseOpfSpine(extractEntryBuffer(data, opfEntry).toString('utf8'));
  const tocLabels = (() => {
    if (!tocPath) return new Map<string, string>();
    const resolvedToc = resolveRelativePath(opfPath, tocPath);
    const tocEntry = entries.get(resolvedToc);
    return tocEntry ? parseTocLabels(extractEntryBuffer(data, tocEntry).toString('utf8'), resolvedToc) : new Map<string, string>();
  })();

  const chapters: Array<{ title: string | null; text: string }> = [];
  for (const href of spinePaths) {
    const resolved = resolveRelativePath(opfPath, href);
    const entry = entries.get(resolved);
    if (!entry) continue;
    const html = extractEntryBuffer(data, entry).toString('utf8');
    const extracted = extractChapterFromHtml(html);
    if (extracted.text.length < 20) continue;
    const tocTitle = tocLabels.get(resolved) ?? null;
    chapters.push({
      title: (tocTitle ?? extracted.title)?.slice(0, 140) ?? null,
      text: extracted.text,
    });
  }

  if (!chapters.length)
    throw new AppError('INVALID_FILE', 'Não foi possível extrair texto legível deste EPUB.');

  const units: EditorialUnit[] = [];
  let fullText = '';
  for (const [index, chapter] of chapters.entries()) {
    if (index > 0) fullText += '\n\n';
    const startOffset = fullText.length;
    fullText += chapter.text;
    const endOffset = fullText.length;
    units.push({
      order: index,
      title: chapter.title ?? `Chapter ${index + 1}`,
      level: 1,
      startOffset,
      endOffset,
      provenance: 'HEADING',
    });
  }
  return { text: fullText, units };
}
