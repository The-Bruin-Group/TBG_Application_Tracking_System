/**
 * Words in an essay answer, as the application form counts them against a
 * question's word limit. Zero-width characters pasted in from Google Docs are
 * stripped first, so a word with U+200B inside it is one word, not two. Hyphenated and
 * apostrophised words count once.
 */
export function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[​-‍﻿]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}
