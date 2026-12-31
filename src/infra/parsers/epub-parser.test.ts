import { describe, expect, test } from 'bun:test';
import { deflateRawSync } from 'node:zlib';
import { extractEpubDocument } from './epub-parser';

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(files: Array<{ name: string; content: string; compress?: boolean }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const raw = Buffer.from(file.content, 'utf8');
    const compressed = file.compress ? deflateRawSync(raw) : raw;
    const method = file.compress ? 8 : 0;
    const checksum = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function makeSampleEpub(extraFiles: Array<{ name: string; content: string }> = []): Buffer {
  return buildZip([
    { name: 'mimetype', content: 'application/epub+zip', compress: false },
    {
      name: 'META-INF/container.xml',
      content: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      compress: true,
    },
    {
      name: 'OEBPS/content.opf',
      content: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>`,
      compress: true,
    },
    {
      name: 'OEBPS/nav.xhtml',
      content: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li><a href="ch1.xhtml">Chapter 1: Mental Models</a></li><li><a href="ch2.xhtml">Chapter 2: Spaced Retrieval</a></li></ol></nav></body></html>`,
      compress: true,
    },
    {
      name: 'OEBPS/ch1.xhtml',
      content: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Mental Models</h1><p>Active reading turns passive prose into structured mental models that survive beyond the current session.</p></body></html>`,
      compress: true,
    },
    {
      name: 'OEBPS/ch2.xhtml',
      content: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Spaced Retrieval</h1><p>Retrieving an idea after a delay strengthens long-term retention far more effectively than re-reading the same paragraph.</p></body></html>`,
      compress: true,
    },
    ...extraFiles,
  ]);
}

describe('extractEpubDocument', () => {
  test('extracts ordered chapters with TOC titles and exact source offsets', () => {
    const parsed = extractEpubDocument(makeSampleEpub());
    expect(parsed.units).toHaveLength(2);
    expect(parsed.units[0]!.title).toBe('Chapter 1: Mental Models');
    expect(parsed.units[1]!.title).toBe('Chapter 2: Spaced Retrieval');
    expect(parsed.text.slice(parsed.units[0]!.startOffset, parsed.units[0]!.endOffset)).toContain(
      'Active reading turns passive prose',
    );
    expect(parsed.text.slice(parsed.units[1]!.startOffset, parsed.units[1]!.endOffset)).toContain(
      'Retrieving an idea after a delay',
    );
  });

  test('rejects DRM-encrypted EPUB files cleanly', () => {
    const drmEpub = makeSampleEpub([
      {
        name: 'META-INF/encryption.xml',
        content: `<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>`,
      },
    ]);
    expect(() => extractEpubDocument(drmEpub)).toThrow('DRM');
  });

  test('rejects corrupt non-ZIP data', () => {
    expect(() => extractEpubDocument(Buffer.from('not an epub archive at all'))).toThrow('ZIP');
  });
});
