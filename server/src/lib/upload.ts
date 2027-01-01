import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { config } from '../config.js';
import { db } from '../db.js';
import { bad } from './errors.js';

export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('file');

// The type is decided from the file's own bytes, never from its name or the browser's claim.
const TYPES = [
  { mime: 'application/pdf', ext: 'pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  { mime: 'image/png', ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
];

export async function saveAttachment(file: Express.Multer.File | undefined, entity: string, entityId: number, userId: number) {
  if (!file) throw bad('Choose a file to upload.');
  const type = TYPES.find((t) => t.magic.every((b, i) => file.buffer[i] === b));
  if (!type) throw bad('Only PDF, PNG and JPEG files are accepted.');
  const storedName = `${randomUUID()}.${type.ext}`;
  await mkdir(config.uploadDir, { recursive: true });
  await writeFile(path.join(config.uploadDir, storedName), file.buffer);
  return db.attachment.create({ data: { storedName, originalName: file.originalname.replace(/[^\w. -]/g, '_').slice(0, 120), mime: type.mime, size: file.size, entity, entityId, uploadedById: userId } });
}
