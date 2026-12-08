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
