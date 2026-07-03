/**
 * Saarthi partner registration backend.
 *
 * Handles registrations from four partner types: home service providers,
 * drivers, hotel/homestay hosts, and real estate/land owners. Each
 * submission is stored in SQLite along with any uploaded verification
 * documents, and can be reviewed through simple admin endpoints.
 *
 * Run:
 *   npm install
 *   cp .env.example .env   (then edit ADMIN_KEY)
 *   npm start
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const PORT = process.env.PORT || 4000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'change-this-to-a-long-random-secret';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'registrations.json');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, '[]');

/* ---------------------------------------------------------------- */
/*  Storage — a small dependency-free JSON file "database"           */
/*  (swap this module out for Postgres/MySQL/etc. once you outgrow   */
/*  a single file; the rest of the app only talks to these helpers). */
/* ---------------------------------------------------------------- */

function readAll() {
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}
function writeAll(rows) {
  fs.writeFileSync(DB_FILE, JSON.stringify(rows, null, 2));
}
// Serializes writes so concurrent requests can't clobber each other.
let writeQueue = Promise.resolve();
function withLock(fn) {
  writeQueue = writeQueue.then(fn, fn);
  return writeQueue;
}

function insertRegistration(record) {
  return withLock(() => {
    const rows = readAll();
    rows.push({ ...record, createdAt: new Date().toISOString() });
    writeAll(rows);
  });
}
function listRegistrations({ type, status } = {}) {
  let rows = readAll();
  if (type) rows = rows.filter(r => r.type === type);
  if (status) rows = rows.filter(r => r.status === status);
  return rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}
function getRegistration(refId) {
  return readAll().find(r => r.referenceId === refId);
}
function updateStatus(refId, status) {
  return withLock(() => {
    const rows = readAll();
    const row = rows.find(r => r.referenceId === refId);
    if (!row) return false;
    row.status = status;
    writeAll(rows);
    return true;
  });
}

/* ---------------------------------------------------------------- */
/*  Validation                                                        */
/* ---------------------------------------------------------------- */

const REQUIRED_BY_TYPE = {
  service: ['serviceCategory', 'experience', 'serviceArea'],
  driver: ['licenseNumber', 'experience', 'tripType'],
  hotel: ['propertyName', 'propertyType', 'rooms', 'pricePerNight'],
  realestate: ['listingType', 'propertyCategory', 'area', 'price', 'propertyLocation'],
};

const COMMON_REQUIRED = ['fullName', 'phone', 'city', 'address', 'entityType', 'type'];

function validateBody(body) {
  const errors = [];
  for (const field of COMMON_REQUIRED) {
    if (!body[field] || String(body[field]).trim() === '') errors.push(`Missing required field: ${field}`);
  }
  if (body.phone && !/^\d{10}$/.test(String(body.phone).trim())) {
    errors.push('Phone number must be exactly 10 digits.');
  }
  const typeFields = REQUIRED_BY_TYPE[body.type];
  if (!typeFields) {
    errors.push(`Unknown registration type: ${body.type}`);
  } else {
    for (const field of typeFields) {
      if (!body[field] || String(body[field]).trim() === '') errors.push(`Missing required field: ${field}`);
    }
  }
  return errors;
}

function generateReferenceId(type) {
  const prefix = { service: 'SRV', driver: 'DRV', hotel: 'HTL', realestate: 'RE' }[type] || 'REG';
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SRT-${prefix}-${Date.now().toString().slice(-6)}${rand}`;
}

/* ---------------------------------------------------------------- */
/*  File uploads                                                     */
/* ---------------------------------------------------------------- */

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, '_');
    cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeName}`);
  },
});

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'application/pdf'];
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 6 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME.includes(file.mimetype)) {
      return cb(new Error('Only JPG, PNG, or PDF files are allowed.'));
    }
    cb(null, true);
  },
});

/* ---------------------------------------------------------------- */
/*  App                                                               */
/* ---------------------------------------------------------------- */

const app = express();
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(cors({
  origin: ALLOWED_ORIGINS.includes('*') ? true : ALLOWED_ORIGINS,
}));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'))); // serves /admin.html

// Basic in-memory rate limiting per IP for the public registration endpoint.
const submissionLog = new Map();
function rateLimit(req, res, next) {
  const ip = req.ip;
  const now = Date.now();
  const windowMs = 10 * 60 * 1000; // 10 minutes
  const entries = (submissionLog.get(ip) || []).filter(t => now - t < windowMs);
  if (entries.length >= 8) {
    return res.status(429).json({ error: 'Too many submissions from this device. Please try again later.' });
  }
  entries.push(now);
  submissionLog.set(ip, entries);
  next();
}

function requireAdmin(req, res, next) {
  if (req.get('x-admin-key') !== ADMIN_KEY) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

/* ---- Public: submit a registration ---- */
app.post(
  '/api/register',
  rateLimit,
  upload.fields([
    { name: 'idProof', maxCount: 1 },
    { name: 'supportingDocs', maxCount: 5 },
  ]),
  async (req, res) => {
    try {
      const body = req.body;
      const errors = validateBody(body);

      const idProofFile = req.files?.idProof?.[0];
      if (!idProofFile) errors.push('ID proof document is required.');

      if (errors.length) {
        // Clean up any uploaded files if validation failed.
        [...(req.files?.idProof || []), ...(req.files?.supportingDocs || [])].forEach(f =>
          fs.unlink(f.path, () => {})
        );
        return res.status(400).json({ error: 'Validation failed', details: errors });
      }

      const referenceId = body.referenceId && body.referenceId.startsWith('SRT-')
        ? body.referenceId
        : generateReferenceId(body.type);

      const supportingDocs = (req.files?.supportingDocs || []).map(f => f.filename);

      await insertRegistration({
        referenceId,
        type: body.type,
        fullName: body.fullName,
        phone: body.phone,
        email: body.email || null,
        city: body.city,
        address: body.address,
        entityType: body.entityType,
        businessName: body.businessName || null,
        status: 'pending',
        details: body,
        idProof: idProofFile.filename,
        supportingDocs,
        submittedAt: body.submittedAt || new Date().toISOString(),
      });

      res.status(201).json({
        status: 'received',
        referenceId,
        message: 'Application received. Our team will verify your documents within 48 hours.',
      });
    } catch (err) {
      console.error('Registration error:', err);
      res.status(500).json({ error: 'Something went wrong while saving your application.' });
    }
  }
);

/* ---- Admin: list / filter registrations ---- */
app.get('/api/registrations', requireAdmin, (req, res) => {
  const { type, status } = req.query;
  const rows = listRegistrations({ type, status });
  res.json(rows.map(formatRow));
});

/* ---- Admin: single registration ---- */
app.get('/api/registrations/:refId', requireAdmin, (req, res) => {
  const row = getRegistration(req.params.refId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(formatRow(row));
});

/* ---- Admin: update status (approve / reject) ---- */
app.patch('/api/registrations/:refId/status', requireAdmin, express.json(), async (req, res) => {
  const { status } = req.body;
  if (!['pending', 'verified', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'status must be pending, verified, or rejected' });
  }
  const updated = await updateStatus(req.params.refId, status);
  if (!updated) return res.status(404).json({ error: 'Not found' });
  res.json({ status: 'updated' });
});

/* ---- Admin: view uploaded documents ---- */
app.use('/api/uploads', requireAdmin, express.static(UPLOAD_DIR));

function formatRow(row) {
  return {
    referenceId: row.referenceId,
    type: row.type,
    fullName: row.fullName,
    phone: row.phone,
    email: row.email,
    city: row.city,
    address: row.address,
    entityType: row.entityType,
    businessName: row.businessName,
    status: row.status,
    details: row.details,
    idProof: row.idProof ? `/api/uploads/${row.idProof}` : null,
    supportingDocs: (row.supportingDocs || []).map(f => `/api/uploads/${f}`),
    submittedAt: row.submittedAt,
    createdAt: row.createdAt,
  };
}

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

// Multer / general error handler (keeps error responses JSON, not HTML stack traces).
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError || err.message?.includes('Only JPG')) {
    return res.status(400).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'Unexpected server error' });
});

app.listen(PORT, () => {
  console.log(`Saarthi backend listening on http://localhost:${PORT}`);
});
