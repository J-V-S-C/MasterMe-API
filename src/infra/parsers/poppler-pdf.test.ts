import { describe, expect, test } from 'bun:test';
import { parsePopplerXml } from './poppler-pdf';

describe('parsePopplerXml structured typography & page boundaries', () => {
  test('preserves page boundaries with form-feed, strips repeating headers/footers, groups same-row spans, and emits heading hierarchy', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<pdf2xml>
  <page number="1" height="1000" width="700">
    <fontspec id="0" size="12" family="Times" color="#000000"/>
    <fontspec id="1" size="20" family="Helvetica" color="#000000"/>
    <fontspec id="2" size="15" family="Helvetica" color="#000000"/>
    <fontspec id="3" size="10" family="Courier" color="#000000"/>
    <text top="40" left="70" width="200" height="12" font="0">The Go Programming Language</text>
    <text top="120" left="70" width="260" height="24" font="1"><b>Chapter 1: Tutorial</b></text>
    <text top="180" left="70" width="220" height="18" font="2"><b>1.1 Hello, World</b></text>
    <text top="220" left="70" width="120" height="14" font="0">Go is a</text>
    <text top="220" left="195" width="90" height="14" font="0"><b>compiled</b></text>
    <text top="220" left="290" width="120" height="14" font="0">language.</text>
    <text top="265" left="70" width="200" height="12" font="3">fmt.Println("hi")</text>
    <text top="940" left="340" width="20" height="12" font="0">1</text>
  </page>
  <page number="2" height="1000" width="700">
    <text top="40" left="70" width="200" height="12" font="0">The Go Programming Language</text>
    <text top="140" left="70" width="400" height="14" font="0">Second page starts cleanly without the running header polluting prose.</text>
    <text top="940" left="340" width="20" height="12" font="0">2</text>
  </page>
  <page number="3" height="1000" width="700">
    <text top="40" left="70" width="200" height="12" font="0">The Go Programming Language</text>
    <text top="140" left="70" width="400" height="14" font="0">Third page confirms repeating margin removal across the book.</text>
    <text top="940" left="340" width="20" height="12" font="0">3</text>
  </page>
</pdf2xml>`;

    const result = parsePopplerXml(xml);
    const pages = result.text.split('\f');
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain('# Chapter 1: Tutorial');
    expect(pages[0]).toContain('## 1.1 Hello, World');
    expect(pages[0]).toContain('Go is a compiled language.');
    expect(pages[0]).toContain('```\nfmt.Println("hi")\n```');
    expect(pages[0]).not.toContain('The Go Programming Language');
    expect(pages[1]).not.toContain('The Go Programming Language');
    expect(pages[1]).toContain('Second page starts cleanly');
    expect(pages[2]).toContain('Third page confirms');
  });
});
