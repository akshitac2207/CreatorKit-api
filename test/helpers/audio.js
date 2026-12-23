// The smallest headers that look like each audio container, padded to a size.
const HEADERS = {
  'audio/webm': Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  'audio/mp4': Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypM4A ')]),
  'audio/ogg': Buffer.from('OggS'),
  'audio/wav': Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WAVE')]),
};

export function audioBytes(type = 'audio/webm', size = 1024) {
  const head = HEADERS[type] ?? Buffer.from('xxxx');
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 7)]);
}
