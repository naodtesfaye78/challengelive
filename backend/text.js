'use strict';

/** text.js - cleans short pieces of text typed by people (report notes, explanations). */

function cleanText(input, max) {
  return String(input === undefined || input === null ? '' : input)
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '')
    .trim()
    .slice(0, max || 300);
}

module.exports = { cleanText };
