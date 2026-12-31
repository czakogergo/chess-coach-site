"use strict";
// Chess Coach piece set: original vector pieces drawn for this project
// (MIT, like the rest of the code). Each piece is a filled body plus a few
// detail lines; colours come from CSS (.pc.w / .pc.b), so one set serves both
// sides. Coordinates use a 100 x 100 box, base at the bottom.

const BASE = `<path class="body" d="M24 80 h52 a4 4 0 0 1 4 4 v4 a3 3 0 0 1 -3 3 H23 a3 3 0 0 1 -3 -3 v-4 a4 4 0 0 1 4 -4 z"/>`;

const PIECE_SVG = {
  p: `
    <path class="body" d="M37 52 C 40 64 34 72 29 80 H71 C 66 72 60 64 63 52 Z"/>
    <ellipse class="body" cx="50" cy="50" rx="16" ry="5"/>
    <circle class="body" cx="50" cy="31" r="13"/>
    ${BASE}`,

  r: `
    <path class="body" d="M35 38 H65 L62 46 V70 L69 80 H31 L38 70 V46 Z"/>
    <path class="body" d="M27 36 V15 H38 V22 H45 V15 H55 V22 H62 V15 H73 V36 Z"/>
    <path class="detail" d="M38 46 H62 M38 70 H62"/>
    ${BASE}`,

  n: `
    <path class="body" d="M30 80 H73 C 75 63 73 45 66 34 C 59 23 50 18 45 18 L 43 10 L 36 19
      C 29 24 23 33 19 42 C 16 49 21 55 28 53 C 33 51 37 48 43 47 C 38 56 31 65 30 80 Z"/>
    <circle class="eye" cx="38" cy="30" r="3"/>
    <path class="detail" d="M58 27 C 66 38 69 56 67 72"/>
    <path class="detail" d="M23 47 L 27 46"/>
    ${BASE}`,

  b: `
    <circle class="body" cx="50" cy="12" r="5"/>
    <path class="body" d="M50 17 C 63 27 68 41 60 54 H40 C 32 41 37 27 50 17 Z"/>
    <path class="detail" d="M54 27 L 46 40"/>
    <ellipse class="body" cx="50" cy="57" rx="15" ry="4.5"/>
    <path class="body" d="M40 60 C 43 70 36 75 32 80 H68 C 64 75 57 70 60 60 Z"/>
    ${BASE}`,

  q: `
    <path class="body" d="M28 72 L17 31 L31 52 L34 22 L43 50 L50 17 L57 50 L66 22 L69 52 L83 31 L72 72 Z"/>
    <circle class="body" cx="17" cy="29" r="4.5"/><circle class="body" cx="34" cy="20" r="4.5"/>
    <circle class="body" cx="50" cy="14" r="4.5"/><circle class="body" cx="66" cy="20" r="4.5"/>
    <circle class="body" cx="83" cy="29" r="4.5"/>
    <path class="body" d="M27 72 H73 L71 80 H29 Z"/>
    <path class="detail" d="M30 64 H70"/>
    ${BASE}`,

  k: `
    <path class="body" d="M46 4 H54 V11 H61 V19 H54 V28 H46 V19 H39 V11 H46 Z"/>
    <path class="body" d="M50 28 C 67 28 79 39 74 53 L67 72 H33 L26 53 C 21 39 33 28 50 28 Z"/>
    <path class="detail" d="M29 52 C 42 47 58 47 71 52 M50 31 V48"/>
    <path class="body" d="M31 72 H69 L71 80 H29 Z"/>
    ${BASE}`,
};

function pieceSvg(symbol) {
  const colour = symbol === symbol.toUpperCase() ? "w" : "b";
  const shape = PIECE_SVG[symbol.toLowerCase()];
  return `<svg class="pc ${colour}" viewBox="0 0 100 100" aria-hidden="true">${shape}</svg>`;
}
