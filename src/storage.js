const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { getStore } = require('./db');

const LOCAL_UPLOAD_DIR = path.resolve(process.cwd(), 'storage', 'uploads');
const FIRESTORE_CHUNK_BYTES = 600 * 1024; // ~800KB base64 per Firestore doc (safely under 1MB limit)

function ensureLocalUploadDir() {
  if (!fs.existsSync(LOCAL_UPLOAD_DIR)) {
    fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
  }
}

function sanitizeExtension(originalName) {
  const ext = path.extname(String(originalName || '')).toLowerCase();
  return /^[.][a-z0-9]{1,10}$/.test(ext) ? ext : '';
}

function decodeOriginalFilename(name) {
  try {
    const converted = Buffer.from(String(name || 'document'), 'latin1').toString('utf8');
    if (converted && !converted.includes('\uFFFD')) {
      return converted;
    }
  } catch {
    // ignore
  }
  return String(name || 'document');
}

async function saveAttachmentFile(file) {
  const id = crypto.randomUUID();
  const originalName = decodeOriginalFilename(file.originalname);
  const ext = sanitizeExtension(originalName);
  const storedName = `${id}${ext}`;
  const mimeType = file.mimetype || 'application/octet-stream';
  const buffer = file.buffer;
  const sizeBytes = file.size || (buffer ? buffer.length : 0);

  // 1. Cloud Firestore chunked blobs (100% free on Firebase Spark + Netlify/Vercel!)
  const store = getStore();
  if (typeof store.saveBlobChunk === 'function') {
    const totalChunks = Math.max(1, Math.ceil(buffer.length / FIRESTORE_CHUNK_BYTES));
    for (let i = 0; i < totalChunks; i++) {
      const slice = buffer.subarray(i * FIRESTORE_CHUNK_BYTES, (i + 1) * FIRESTORE_CHUNK_BYTES);
      await store.saveBlobChunk(`${id}_chunk_${i}`, {
        attachment_id: id,
        chunk_index: i,
        total_chunks: totalChunks,
        data_b64: slice.toString('base64'),
        created_at: new Date().toISOString()
      });
    }

    return {
      id,
      original_name: originalName,
      stored_name: id,
      storage_provider: 'firestore_rest_blob',
      chunk_count: totalChunks,
      mime_type: mimeType,
      size_bytes: sizeBytes,
      created_at: new Date().toISOString()
    };
  }

  // 2. Local private disk (local development preview only)
  ensureLocalUploadDir();
  const diskPath = path.join(LOCAL_UPLOAD_DIR, storedName);
  fs.writeFileSync(diskPath, buffer);
  return {
    id,
    original_name: originalName,
    stored_name: storedName,
    storage_provider: 'local_private',
    mime_type: mimeType,
    size_bytes: sizeBytes,
    created_at: new Date().toISOString()
  };
}

async function getAttachmentReadStream(attachment) {
  if (attachment.storage_provider === 'firestore_rest_blob') {
    const store = getStore();
    if (typeof store.getBlobChunk !== 'function') return null;
    const totalChunks = Number(attachment.chunk_count || 1);
    const buffers = [];
    for (let i = 0; i < totalChunks; i++) {
      const chunk = await store.getBlobChunk(`${attachment.stored_name}_chunk_${i}`);
      if (!chunk || !chunk.data_b64) return null;
      buffers.push(Buffer.from(chunk.data_b64, 'base64'));
    }
    return Readable.from(Buffer.concat(buffers));
  }

  const safeName = path.basename(attachment.stored_name);
  const diskPath = path.join(LOCAL_UPLOAD_DIR, safeName);
  if (!fs.existsSync(diskPath)) return null;
  return fs.createReadStream(diskPath);
}

async function deleteAttachmentFile(attachment) {
  try {
    if (attachment.storage_provider === 'firestore_rest_blob') {
      const store = getStore();
      if (typeof store.deleteBlobChunk !== 'function') return;
      const totalChunks = Number(attachment.chunk_count || 1);
      for (let i = 0; i < totalChunks; i++) {
        await store.deleteBlobChunk(`${attachment.stored_name}_chunk_${i}`);
      }
      return;
    }

    const safeName = path.basename(attachment.stored_name);
    const diskPath = path.join(LOCAL_UPLOAD_DIR, safeName);
    if (fs.existsSync(diskPath)) {
      fs.unlinkSync(diskPath);
    }
  } catch (err) {
    console.warn('[Storage] Failed to delete file:', attachment.stored_name, err.message);
  }
}

module.exports = {
  saveAttachmentFile,
  getAttachmentReadStream,
  deleteAttachmentFile
};
