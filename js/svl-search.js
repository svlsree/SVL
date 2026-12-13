/**
 * Shared typo-tolerant fuzzy search for SVL Machines categories and products.
 * Supports exact matches, prefixes, Damerau-Levenshtein spelling mistakes,
 * merged/split words (e.g. "powertools"), and misspelled prefixes on category
 * and product names while rejecting unrelated or gibberish queries.
 */

const STOPWORDS = new Set(["and", "for", "the", "with", "of", "in", "to", "by", "or", "a", "an"]);

export function normalizeSearchText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokenizeSearchText(value) {
  const norm = normalizeSearchText(value);
  return norm ? norm.split(/\s+/).filter(Boolean) : [];
}

/**
 * Optimal string alignment (restricted Damerau-Levenshtein) distance.
 * Counts adjacent transpositions (e.g. "balre" -> "baler") as 1 edit.
 */
export function damerauLevenshtein(a, b) {
  const la = a.length;
  const lb = b.length;
  if (a === b) return 0;
  if (la === 0) return lb;
  if (lb === 0) return la;

  const dp = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
  for (let i = 0; i <= la; i += 1) dp[i][0] = i;
  for (let j = 0; j <= lb; j += 1) dp[0][j] = j;

  for (let i = 1; i <= la; i += 1) {
    for (let j = 1; j <= lb; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[la][lb];
}

function getMaxEditsForLength(len) {
  if (len <= 2) return 0;
  if (len <= 5) return 1;
  if (len <= 8) return 2;
  return 3;
}

function isSameMultiset(a, b) {
  if (a.length !== b.length) return false;
  return a.split("").sort().join("") === b.split("").sort().join("");
}

function buildTargetTokens(normText) {
  const tokens = tokenizeSearchText(normText);
  const expanded = [...tokens];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    expanded.push(`${tokens[i]}${tokens[i + 1]}`);
  }
  return expanded;
}

function scoreSingleToken(qTok, rawFieldNorm, targetTokens, allowFuzzy = true) {
  if (!qTok) return 0;

  let best = 0;
  for (const tTok of targetTokens) {
    if (tTok === qTok) return 1.0;
    if (tTok.startsWith(qTok) && qTok.length >= 2) {
      best = Math.max(best, 0.92);
    }
  }
  if (best >= 0.92) return best;

  if (rawFieldNorm.includes(qTok)) {
    return 0.88;
  }

  if (!allowFuzzy || qTok.length <= 2) return 0;

  const maxEdits = getMaxEditsForLength(qTok.length);

  for (const tTok of targetTokens) {
    if (tTok.length < 3) continue;

    const effectiveMaxEdits = qTok.length >= 5 && tTok.length >= 7 ? Math.max(maxEdits, 2) : maxEdits;
    if (Math.abs(tTok.length - qTok.length) <= effectiveMaxEdits) {
      const dist = damerauLevenshtein(qTok, tTok);
      if (dist <= effectiveMaxEdits) {
        if (qTok.length === 3) {
          // For 3-letter words allow adjacent transposition (e.g. "ccn" -> "cnc")
          // or single-char substitution with matching first letter.
          if (isSameMultiset(qTok, tTok) || (dist === 1 && qTok[0] === tTok[0])) {
            best = Math.max(best, 0.72);
          }
          continue;
        }

        const maxLen = Math.max(qTok.length, tTok.length);
        const sim = 1 - dist / maxLen;
        if (sim >= 0.7) {
          best = Math.max(best, 0.55 + sim * 0.3);
        }
      }
    }

    // Misspelled prefix against longer word prefix (e.g. "agreg" -> "aggregate")
    if (qTok.length >= 5 && tTok.length > qTok.length) {
      const slice = tTok.slice(0, qTok.length);
      const dist = damerauLevenshtein(qTok, slice);
      const prefMaxEdits = qTok.length >= 8 ? 2 : 1;
      if (dist <= prefMaxEdits) {
        const sim = 1 - dist / qTok.length;
        if (sim >= 0.72) {
          best = Math.max(best, 0.5 + sim * 0.25);
        }
      }
    }
  }

  return best;
}

function getEffectiveQueryTokens(query) {
  const all = tokenizeSearchText(query);
  if (!all.length) return [];
  const nonStop = all.filter((tok) => !STOPWORDS.has(tok));
  return nonStop.length ? nonStop : all;
}

/**
 * Score how well a query matches a list of weighted `{ text, weight, fuzzy }` fields.
 * Returns `0` if any meaningful query token fails to match across the fields.
 */
export function scoreWeightedFields(fields, query) {
  const qTokens = getEffectiveQueryTokens(query);
  if (!qTokens.length) return 1;

  const normalizedFields = (fields || [])
    .filter((f) => f && f.text)
    .map((f) => {
      const norm = normalizeSearchText(f.text);
      return {
        norm,
        tokens: buildTargetTokens(norm),
        weight: Number(f.weight) || 1,
        fuzzy: f.fuzzy !== false
      };
    });

  if (!normalizedFields.length) return 0;

  const fullQueryNorm = qTokens.join(" ");
  let phraseBonus = 0;
  for (const field of normalizedFields) {
    if (fullQueryNorm.length >= 3 && field.norm.includes(fullQueryNorm)) {
      phraseBonus = Math.max(phraseBonus, 0.35 * field.weight);
    }
  }

  let totalScore = 0;
  for (const qTok of qTokens) {
    let bestTokenFieldScore = 0;
    for (const field of normalizedFields) {
      const tokScore = scoreSingleToken(qTok, field.norm, field.tokens, field.fuzzy);
      if (tokScore > 0) {
        bestTokenFieldScore = Math.max(bestTokenFieldScore, tokScore * field.weight);
      }
    }
    if (bestTokenFieldScore <= 0) {
      return 0;
    }
    totalScore += bestTokenFieldScore;
  }

  return totalScore / qTokens.length + phraseBonus;
}

export function matchesFuzzyQuery(textOrList, query) {
  const fields = Array.isArray(textOrList)
    ? textOrList.map((item) =>
        typeof item === "string" ? { text: item, weight: 1, fuzzy: true } : item
      )
    : [{ text: String(textOrList || ""), weight: 1, fuzzy: true }];
  return scoreWeightedFields(fields, query) > 0;
}

function isCategorySearchable(cat) {
  if (!cat) return false;
  if (cat.slug === "other-equipments") {
    return Array.isArray(cat.models) && cat.models.length > 0;
  }
  return true;
}

/**
 * Search across all visible categories and their products with typo tolerance.
 * Returns sorted `{ matchedCategories, matchedProducts }`.
 */
export function searchCatalog(categories, query, options = {}) {
  const {
    categoryLimit = 6,
    productLimit = 24
  } = options;

  const qNorm = normalizeSearchText(query);
  const visibleCategories = (Array.isArray(categories) ? categories : []).filter(isCategorySearchable);

  if (!qNorm) {
    const defaultCats = visibleCategories.slice(0, categoryLimit).map((cat) => ({ cat, score: 1 }));
    const defaultProducts = [];
    for (const cat of visibleCategories) {
      for (const m of cat.models || []) {
        defaultProducts.push({ cat, m, score: 1 });
        if (defaultProducts.length >= productLimit) break;
      }
      if (defaultProducts.length >= productLimit) break;
    }
    return {
      query: String(query || "").trim(),
      matchedCategories: defaultCats,
      matchedProducts: defaultProducts
    };
  }

  const matchedCategories = [];
  const matchedProducts = [];

  for (const cat of visibleCategories) {
    const catScore = scoreWeightedFields(
      [
        { text: cat.title, weight: 1.5, fuzzy: true },
        { text: cat.slug, weight: 1.2, fuzzy: true },
        { text: cat.tagline, weight: 1.0, fuzzy: true },
        { text: cat.introText, weight: 0.7, fuzzy: false },
        { text: cat.code, weight: 0.8, fuzzy: false }
      ],
      query
    );
    if (catScore > 0) {
      matchedCategories.push({ cat, score: catScore });
    }

    for (const m of cat.models || []) {
      const specsText = (m.specs || []).map((s) => `${s.label} ${s.value}`).join(" ");
      const prodScore = scoreWeightedFields(
        [
          { text: m.name, weight: 1.8, fuzzy: true },
          { text: cat.title, weight: 1.15, fuzzy: true },
          { text: m.price, weight: 0.6, fuzzy: false },
          { text: m.description, weight: 0.75, fuzzy: false },
          { text: specsText, weight: 0.7, fuzzy: false }
        ],
        query
      );
      if (prodScore > 0) {
        matchedProducts.push({ cat, m, score: prodScore });
      }
    }
  }

  matchedCategories.sort((a, b) => b.score - a.score || (a.cat.displayOrder || 99) - (b.cat.displayOrder || 99));
  matchedProducts.sort((a, b) => b.score - a.score);

  return {
    query: String(query || "").trim(),
    matchedCategories: matchedCategories.slice(0, categoryLimit),
    matchedProducts: matchedProducts.slice(0, productLimit)
  };
}
