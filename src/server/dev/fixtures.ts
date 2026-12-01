/** Generated sample files for the development simulators (no download, no external asset). */

export async function samplePhoto(label: string): Promise<Buffer> {
  const { Jimp } = await import("@/server/adapters/photo");
  const photo = new Jimp({ width: 600, height: 450, color: 0x9cc9f0ff });
  const roof = label.length % 2 === 0 ? 0xb9773aff : 0x8e5834ff;
  photo.scan((x, y) => {
    const height = (x > 120 && x < 480) ? 105 + Math.abs(x - 300) * 0.65 : 222;
    if (y >= 320) photo.setPixelColor(0x8a6d4bff, x, y);
    else if (y >= 218 && x >= 130 && x <= 470) photo.setPixelColor(0xe9e1d4ff, x, y);
    if (x >= 120 && x <= 480 && y >= height && y < height + 10) photo.setPixelColor(roof, x, y);
  });
  return photo.getBuffer("image/jpeg", { quality: 80 });
}

/** One second of silence (valid WAV) to simulate a voice note. */
export function sampleVoice(seconds = 1): Buffer {
  const rate = 8000;
  const samples = rate * seconds;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  // Tiny noise so that two simulated voices never have the same hash (transcripts are keyed by content).
  for (let i = 0; i < 64; i++) buffer.writeInt16LE(Math.floor(Math.random() * 20) - 10, 44 + i * 2);
  return buffer;
}

export async function samplePdf(title: string, lines: string[]): Promise<Buffer> {
  const { default: PDFDocument } = await import("pdfkit");
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.fontSize(18).text(title);
    doc.moveDown();
    doc.fontSize(11);
    for (const line of lines) doc.text(line);
    doc.end();
  });
}
