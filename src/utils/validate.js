// Input checks shared by controllers. Throw ValidationError; controllers turn it into a 400.
export class ValidationError extends Error {}

export const MAX_TEXT = 100;
export const MAX_PLATFORMS = 10;
export const MAX_PLATFORM_LENGTH = 30;

export function readText(value, field, max = MAX_TEXT) {
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  const text = value.trim();
  if (text.length > max) throw new ValidationError(`${field} must be at most ${max} characters`);
  return text;
}

export function readPlatforms(value) {
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string')) {
    throw new ValidationError('platforms must be an array of strings');
  }
  const platforms = [...new Set(value.map((p) => p.trim().toLowerCase()).filter(Boolean))];
  if (platforms.length > MAX_PLATFORMS) {
    throw new ValidationError(`platforms can have at most ${MAX_PLATFORMS} items`);
  }
  if (platforms.some((p) => p.length > MAX_PLATFORM_LENGTH)) {
    throw new ValidationError(`each platform must be at most ${MAX_PLATFORM_LENGTH} characters`);
  }
  return platforms;
}

export function readDate(value, field) {
  const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new ValidationError(`${field} must be a valid date`);
  }
  return date;
}

export const MAX_HASHTAGS = 30;
export const MAX_HASHTAG_LENGTH = 100;

// Trims, adds a leading #, removes spaces and case-insensitive duplicates.
export function readHashtags(value) {
  if (!Array.isArray(value) || value.some((t) => typeof t !== 'string')) {
    throw new ValidationError('hashtags must be an array of strings');
  }
  const seen = new Set();
  const tags = [];
  for (const raw of value) {
    const tag = raw.trim().replace(/^#+/, '').replace(/\s+/g, '');
    if (!tag || seen.has(tag.toLowerCase())) continue;
    if (tag.length > MAX_HASHTAG_LENGTH) {
      throw new ValidationError(`each hashtag must be at most ${MAX_HASHTAG_LENGTH} characters`);
    }
    seen.add(tag.toLowerCase());
    tags.push(`#${tag}`);
  }
  if (tags.length > MAX_HASHTAGS) {
    throw new ValidationError(`hashtags can have at most ${MAX_HASHTAGS} items`);
  }
  return tags;
}

// Trims items, drops empty ones and case-insensitive duplicates (first spelling wins).
export function readStringList(value, field, { maxItems, maxLength }) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ValidationError(`${field} must be an array of strings`);
  }
  const seen = new Set();
  const items = [];
  for (const raw of value) {
    const item = raw.trim();
    if (!item || seen.has(item.toLowerCase())) continue;
    if (item.length > maxLength) {
      throw new ValidationError(`each item in ${field} must be at most ${maxLength} characters`);
    }
    seen.add(item.toLowerCase());
    items.push(item);
  }
  if (items.length > maxItems) {
    throw new ValidationError(`${field} can have at most ${maxItems} items`);
  }
  return items;
}

// A whole number >= 0 (views, likes, comments). Strings like "12" are rejected.
export function readCount(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${field} must be a whole number of 0 or more`);
  }
  return value;
}
