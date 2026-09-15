/**
 * The application form's rules, kept out of the page so they can be tested
 * against the code that runs rather than a copy of it.
 */

/**
 * Words in an essay answer, as the word limit counts them.
 *
 * A word starts with a letter or digit and may continue through apostrophes,
 * periods and hyphens, so "state-of-the-art", "don't" and "3.95" are one word
 * each and bare punctuation or emoji is none. Zero-width characters that ride
 * along when pasting from Google Docs or Word are stripped first.
 */
export function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[​-‍﻿]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}
